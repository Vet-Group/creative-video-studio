// The real adapters are wired by key, and read input assets from the bucket; fetch is faked, so no test reaches a provider.
import { BAKEOFF_MODELS, type ImageModelConfig } from '@cvs/core/models';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { assetReader, cropToRatio, fitForInline, MAX_INLINE_BYTES, padToRatio, realProviders } from './real-providers';

const asset = { s3_key: 'inputs/a1', mime: 'image/png' };
const pool = (rows: unknown[]) => ({ query: vi.fn(async () => ({ rows })) }) as never;
const png = (w: number, h: number, noise = false, alpha = false) => {
  const c = alpha ? 4 : 3;
  return sharp(noise ? Buffer.from(Array.from({ length: w * h * c }, (_, i) => (i * 7919 + (i >> 5) * 104729) % 251)) : Buffer.alloc(w * h * c, 200), { raw: { width: w, height: h, channels: c } })
    .png().toBuffer().then((b) => new Uint8Array(b));
};
const small = await png(4, 4);
const read = vi.fn(async () => small);
const SMALL_URL = `data:image/png;base64,${Buffer.from(small).toString('base64')}`;

afterEach(() => vi.unstubAllGlobals());

describe('realProviders', () => {
  test('the LLM calls go to OpenAI when OPENAI_API_KEY is set, else to fal, and nowhere without either key', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(String(url));
      const usage = { prompt_tokens: 10, completion_tokens: 10 };
      // One option long enough for its range, so a suggestion run is its three direction calls with no second call.
      const content = JSON.stringify({ text: 'x'.repeat(80) });
      return new Response(JSON.stringify(url.includes('openai') ? { choices: [{ message: { content } }], usage } : { output: content, usage: { cost: 0.001 } }));
    });
    const both = realProviders(pool([]), { FAL_KEY: 'k', OPENAI_API_KEY: 'sk' });
    expect(await both.enhance!('p', 'video', 100)).toMatchObject({ provider: 'openai', model: 'gpt-6-luna' });
    expect(await both.suggest!({ field: 'brief', text: '', context: '', max: 100 })).toMatchObject({ provider: 'openai', model: 'gpt-6-luna' });
    expect(Object.keys(both.providers)).toEqual(['fal']); // the video models stay on fal
    const fal = realProviders(pool([]), { FAL_KEY: 'k' });
    expect(await fal.enhance!('p', 'video', 100)).toMatchObject({ provider: 'fal', model: 'google/gemini-2.5-flash' });
    expect(await fal.suggest!({ field: 'brief', text: '', context: '', max: 100 })).toMatchObject({ provider: 'fal' });
    expect(urls).toEqual([...Array(4).fill('https://api.openai.com/v1/chat/completions'), ...Array(4).fill('https://fal.run/openrouter/router')]); // enhance, then 3 directions
    const none = realProviders(pool([]), {});
    expect([none.enhance, none.suggest]).toEqual([undefined, undefined]);
  });

  test('wires fal (video and image) only when its key is set, and no longer wires Replicate', () => {
    expect(realProviders(pool([]), {})).toEqual({ providers: {}, imageProviders: {}, vertexAccounts: [] });
    const fal = realProviders(pool([]), { FAL_KEY: 'k' });
    expect([Object.keys(fal.providers), Object.keys(fal.imageProviders!)]).toEqual([['fal'], ['fal']]);
    const stale = realProviders(pool([]), { FAL_KEY: 'k', REPLICATE_API_TOKEN: 't' }); // a leftover token on a server enables nothing
    expect([Object.keys(stale.providers), Object.keys(stale.imageProviders!)]).toEqual([['fal'], ['fal']]);
    const alone = realProviders(pool([]), { FAL_KEY_NEXT: 'n' }); // the team key alone wires nothing: it only takes over from FAL_KEY
    expect([Object.keys(alone.providers), Object.keys(alone.imageProviders!)]).toEqual([[], []]);
    const byteplus = realProviders(pool([]), { BYTEPLUS_ARK_API_KEY: 'k' });
    expect([Object.keys(byteplus.providers), Object.keys(byteplus.imageProviders!)]).toEqual([['byteplus'], ['byteplus']]);
  });

  test('wires Vertex image models from the key file, with the project from the env or else the key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cvs-vertex-'));
    const file = join(dir, 'key.json');
    writeFileSync(file, JSON.stringify({ client_email: 'sa@p.iam.gserviceaccount.com', private_key: 'unused', project_id: 'from-key' }));
    try {
      const vertex = realProviders(pool([]), { GOOGLE_APPLICATION_CREDENTIALS: file });
      expect([Object.keys(vertex.providers), Object.keys(vertex.imageProviders!)]).toEqual([['vertex'], ['vertex']]);
      expect(vertex.vertexAccounts.map((a) => a.project)).toEqual(['from-key']);
      writeFileSync(file, JSON.stringify({ client_email: 'sa@p.iam.gserviceaccount.com', private_key: 'unused' }));
      expect(Object.keys(realProviders(pool([]), { GOOGLE_APPLICATION_CREDENTIALS: file, GOOGLE_CLOUD_PROJECT: 'p' }).imageProviders!)).toEqual(['vertex']);
      expect(() => realProviders(pool([]), { GOOGLE_APPLICATION_CREDENTIALS: file })).toThrow(/GOOGLE_CLOUD_PROJECT/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  // The large alpha PNG is already 16:9, so only fitForInline's WebP needs turning back into PNG; the others are cropped to 16:9 as JPEG.
  test.each([
    ['large alpha PNG', 'image/png', [2048, 1152]],
    ['small WebP', 'image/jpeg', [4, 2]],
    ['portrait PNG', 'image/jpeg', [600, 338]],
  ] as const)('normalizes %s only for Vertex video through the asset reader, cropped to the ratio', async (kind, sent, size) => {
    const bytes = kind === 'large alpha PNG' ? await png(2560, 1440, false, true) : kind === 'portrait PNG' ? await png(600, 800) : new Uint8Array(await sharp(small).webp().toBuffer());
    const mime = kind === 'small WebP' ? 'image/webp' : 'image/png';
    const dir = mkdtempSync(join(tmpdir(), 'cvs-veo-'));
    const file = join(dir, 'key.json');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(file, JSON.stringify({ client_email: 'sa@test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'test' }));
    const predictions: any[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'fake', expires_in: 3600 });
      predictions.push(JSON.parse(init.body as string));
      return Response.json({ name: 'projects/test/locations/us-central1/publishers/google/models/veo-3.1-generate-001/operations/abc' });
    });
    try {
      // The same fake row answers the asset lookup and the active account (settings.vertex_active_project).
      const db = pool([{ ...asset, mime, vertex_active_project: 'test' }]);
      const unchanged = await assetReader(db, async () => bytes)('asset://a');
      expect(unchanged.contentType).toBe(kind === 'portrait PNG' ? 'image/png' : 'image/webp');
      const { providers } = realProviders(db, { GOOGLE_APPLICATION_CREDENTIALS: file }, async () => bytes);
      const { providerJobId } = await providers.vertex!.submit({ model: { ...BAKEOFF_MODELS[0]!, provider: 'vertex', endpoint: 'veo-3.1-generate-001', outputResolution: '720p' }, prompt: 'p', imageUrls: ['asset://a'], ratio: '16:9', durationSec: 4 });
      expect(providerJobId).toMatch(/^acct:test\|vertex-veo-v1:/);
      expect(predictions).toHaveLength(1);
      const image = predictions[0].instances[0].image;
      const meta = await sharp(Buffer.from(image.bytesBase64Encoded, 'base64')).metadata();
      expect([image.mimeType, `image/${meta.format}`, [meta.width, meta.height]]).toEqual([sent, sent, size]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('sends a Gemini Omni job to the Interactions API of the active Vertex account, with the WebP input as it is, and polls it there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cvs-omni-'));
    const file = join(dir, 'key.json');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(file, JSON.stringify({ client_email: 'sa@test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'test' }));
    const calls: { url: string; body?: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'fake', expires_in: 3600 });
      calls.push({ url, body: init.body ? JSON.parse(init.body as string) : undefined });
      return Response.json({ id: 'abc', status: 'in_progress' });
    });
    try {
      const bytes = new Uint8Array(await sharp(small).webp().toBuffer());
      const { providers } = realProviders(pool([{ ...asset, mime: 'image/webp', vertex_active_project: 'test' }]), { GOOGLE_APPLICATION_CREDENTIALS: file }, async () => bytes);
      const model = { ...BAKEOFF_MODELS[0]!, provider: 'vertex' as const, endpoint: 'gemini-omni-1.2-flash', outputResolution: '720p', usdPerSecond: 0.0695 };
      const { providerJobId } = await providers.vertex!.submit({ model, prompt: 'p', imageUrls: ['asset://a'], ratio: '9:16', durationSec: 5 });
      expect(providerJobId).toMatch(/^acct:test\|vertex-omni-v1:/);
      expect(calls[0]!.url).toBe('https://aiplatform.googleapis.com/v1beta1/projects/test/locations/global/interactions');
      expect(calls[0]!.body.input[1]).toMatchObject({ type: 'image', mime_type: 'image/webp' });
      expect(await providers.vertex!.status({ providerJobId, model })).toEqual({ state: 'running' });
      expect(calls[1]!.url).toBe('https://aiplatform.googleapis.com/v1beta1/projects/test/locations/global/interactions/abc');
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('submits a Kling job to fal with the input asset inlined from the bucket', async () => {
    const calls: { url: string; body: { image_urls: string[]; duration: string } }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ request_id: 'req-1' }));
    });
    const { providers } = realProviders(pool([asset]), { FAL_KEY: 'k' }, read);
    const out = await providers.fal!.submit({ model: BAKEOFF_MODELS[0]!, prompt: 'p', imageUrls: ['asset://a1'], ratio: '9:16', durationSec: 5 });
    expect(out).toEqual({ providerJobId: '5:req-1' });
    expect(calls).toEqual([{ url: 'https://queue.fal.run/fal-ai/kling-video/o3/pro/reference-to-video', body: expect.objectContaining({ image_urls: [SMALL_URL], duration: '5' }) }]);
    expect(read).toHaveBeenCalledWith('inputs/a1');
  });

  test('every fal video and image provider sends the start timeout it is given, so fal drops a request no runner started by then', async () => {
    const sent: { auth?: string; start?: string }[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      sent.push({ auth: init.headers.Authorization, start: init.headers['X-Fal-Request-Start-Timeout'] });
      return new Response(JSON.stringify({ request_id: 'r' }));
    });
    const image = { id: 'nb', provider: 'fal', endpoint: 'fal-ai/nano-banana-pro/edit', label: 'NB', ratios: ['1:1'], maxImages: 4, imagePrices: { '1K': '0.15' }, features: ['image'] } as ImageModelConfig;
    // FAL_KEY's account, then the team's (FAL_KEY_NEXT once settings.fal_next_at is set: the stub pool answers every query with the row).
    for (const [env, row] of [[{ FAL_KEY: 'k' }, asset], [{ FAL_KEY: 'k', FAL_KEY_NEXT: 'n' }, { ...asset, s: true }]] as const) {
      const { providers, imageProviders } = realProviders(pool([row]), env, read, undefined, undefined, 7200);
      await providers.fal!.submit({ model: BAKEOFF_MODELS[0]!, prompt: 'p', imageUrls: ['asset://a1'], ratio: '9:16', durationSec: 5 });
      await imageProviders!.fal!.submit({ model: image, prompt: 'p', imageUrls: ['asset://a1'], ratio: '1:1', resolution: '1K' });
    }
    const start = '7200';
    expect(sent).toEqual([{ auth: 'Key k', start }, { auth: 'Key k', start }, { auth: 'Key n', start }, { auth: 'Key n', start }]);
  });
});

describe('cropToRatio', () => {
  test('centre-crops to the ratio, never enlarging', async () => {
    const size = async (out: { bytes: Uint8Array }) => sharp(out.bytes).metadata().then((m) => [m.width, m.height]);
    const wide = await png(1200, 800);
    expect(await size(await cropToRatio(wide, '9:16'))).toEqual([450, 800]);
    expect(await size(await cropToRatio(wide, '1:1'))).toEqual([800, 800]);
    expect(await size(await cropToRatio(await png(300, 1000), '1:1'))).toEqual([300, 300]);
    expect((await cropToRatio(await png(40, 40, false, true), '9:16')).contentType).toBe('image/png'); // transparency kept
    await expect(cropToRatio(wide, 'auto')).rejects.toThrow('cannot crop');
  });

  test('a fal endpoint that follows the input image gets the asset cropped to the chosen ratio', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ request_id: 'req-2' }));
    });
    const wide = await png(1200, 800);
    const { providers } = realProviders(pool([asset]), { FAL_KEY: 'k' }, async () => wide);
    const model = { ...BAKEOFF_MODELS[0]!, endpoint: 'fal-ai/kling-video/v3/pro/image-to-video' };
    await providers.fal!.submit({ model, prompt: 'p', imageUrls: ['asset://a1'], ratio: '9:16', durationSec: 5 });
    const sent = Buffer.from((bodies[0]!.start_image_url as string).split(',')[1]!, 'base64');
    expect(await sharp(sent).metadata().then((m) => [m.width, m.height])).toEqual([450, 800]);
    expect(bodies[0]).toEqual({ prompt: 'p', start_image_url: expect.any(String), duration: '5', generate_audio: false });
  });
});

describe('padToRatio', () => {
  const solid = (w: number, h: number, background: string) => sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer().then((b) => new Uint8Array(b));
  const size = async (out: { bytes: Uint8Array }) => sharp(out.bytes).metadata().then((m) => [m.width, m.height]);
  const pixel = async (out: { bytes: Uint8Array }, x: number, y: number) => {
    const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
    return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  };
  const near = (got: number[], want: number[]) => got.forEach((c, i) => expect(Math.abs(c - want[i]!)).toBeLessThanOrEqual(3));

  test('pads a wide image to 9:16 with white bands and the whole original, red bar to both edges, kept', async () => {
    // The bar is 37.5% of the image: a whole-image mean would tint the bands pink.
    const wide = await sharp(await solid(1200, 800, '#ffffff')).composite([{ input: { create: { width: 1200, height: 300, channels: 3, background: '#ff0000' } }, top: 250, left: 0 }]).png().toBuffer();
    const out = await padToRatio(new Uint8Array(wide), '9:16');
    const [w, h] = (await size(out)) as [number, number];
    expect([w, h]).toEqual([1200, 2133]);
    expect(Math.abs(w / h - 9 / 16)).toBeLessThan(0.001);
    near(await pixel(out, 0, 1066), [255, 0, 0]);
    near(await pixel(out, 1199, 1066), [255, 0, 0]);
    near(await pixel(out, 600, 5), [255, 255, 255]);
    near(await pixel(out, 600, 2128), [255, 255, 255]);
  });

  test('each band takes the colour of its own edge', async () => {
    const square = await sharp(await solid(800, 800, '#3366cc')).composite([{ input: { create: { width: 800, height: 400, channels: 3, background: '#cc6633' } }, top: 400, left: 0 }]).png().toBuffer();
    const out = await padToRatio(new Uint8Array(square), '9:16');
    near(await pixel(out, 400, 5), [51, 102, 204]);
    near(await pixel(out, 400, (await size(out))[1]! - 5), [204, 102, 51]);
    const tall = await sharp(await solid(400, 1000, '#3366cc')).composite([{ input: { create: { width: 200, height: 1000, channels: 3, background: '#cc6633' } }, top: 0, left: 200 }]).png().toBuffer();
    const sides = await padToRatio(new Uint8Array(tall), '9:16');
    const [w] = (await size(sides)) as [number, number];
    expect(w).toBe(563);
    near(await pixel(sides, 5, 500), [51, 102, 204]);
    near(await pixel(sides, w - 5, 500), [204, 102, 51]);
  });

  test('pads the sides of a tall image, keeps one already at the ratio, and flattens transparency onto white', async () => {
    expect(await size(await padToRatio(await png(300, 1000), '9:16'))).toEqual([563, 1000]);
    expect(await size(await padToRatio(await png(450, 800), '9:16'))).toEqual([450, 800]);
    const clear = await sharp({ create: { width: 450, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const out = await padToRatio(new Uint8Array(clear), '9:16');
    expect(out.contentType).toBe('image/jpeg');
    near(await pixel(out, 225, 400), [255, 255, 255]);
    await expect(padToRatio(await png(40, 40), 'auto')).rejects.toThrow('cannot pad to ratio auto');
  });

  test('the asset reader pads instead of cropping when asked', async () => {
    const out = await assetReader(pool([asset]), async () => png(1200, 800))('asset://a1', { ratio: '9:16', pad: true });
    const [w, h] = (await size(out)) as [number, number];
    expect(Math.abs(w / h - 9 / 16)).toBeLessThan(0.002);
    expect(h).toBe(2048); // 1200x2133 is shrunk to the 2048 px limit, ±1 px of 9:16
  });
});

describe('assetReader', () => {
  test('reads the bytes and type of an asset, and refuses one that is gone', async () => {
    expect(await assetReader(pool([asset]), read)('asset://a1')).toEqual({ bytes: small, contentType: 'image/png' });
    await expect(assetReader(pool([]), read)('asset://gone')).rejects.toThrow('asset not found');
  });

  test('passes a video through untouched, even when a crop is asked for', async () => {
    const video = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    expect(await assetReader(pool([{ s3_key: 'assets/v1', mime: 'video/mp4' }]), async () => video)('asset://v1', { ratio: '9:16' })).toEqual({ bytes: video, contentType: 'video/mp4' });
  });

  test('puts a transparent image on white when asked to flatten, and leaves it, or an opaque one, as it is otherwise', async () => {
    const cutout = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
    const flat = await assetReader(pool([asset]), async () => cutout)('asset://a1', { flatten: true });
    const { data, info } = await sharp(flat.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([flat.contentType, info.channels, Math.min(...data)]).toEqual(['image/jpeg', 3, 255]); // white, not the black under the alpha
    expect(await assetReader(pool([asset]), async () => cutout)('asset://a1')).toEqual({ bytes: cutout, contentType: 'image/png' });
    expect(await assetReader(pool([asset]), read)('asset://a1', { flatten: true })).toEqual({ bytes: small, contentType: 'image/png' });
  });

  test('reads a mask at the size its photo is sent at, two-tone and still a PNG, though the photo is shrunk', async () => {
    const files: Record<string, Uint8Array> = {
      photo: await png(3000, 2000, true), // noisy and large: sent as a 2048 px JPEG
      mask: new Uint8Array(await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#000000' } }).composite([{ input: { create: { width: 600, height: 400, channels: 3, background: '#ffffff' } }, left: 300, top: 200 }]).png().toBuffer()),
    };
    const db = { query: vi.fn(async (_sql: string, [id]: string[]) => ({ rows: [{ s3_key: id, mime: 'image/png' }] })) } as never;
    const reader = assetReader(db, async (key) => files[key]!);
    const photo = await reader('asset://photo');
    const mask = await reader('asset://mask', { like: 'asset://photo' });
    const [p, m] = await Promise.all([sharp(photo.bytes).metadata(), sharp(mask.bytes).metadata()]);
    expect(p.width).toBeLessThan(3000); // the photo was shrunk
    expect([mask.contentType, m.format, m.width, m.height]).toEqual(['image/png', 'png', p.width, p.height]);
    const { data, info } = await sharp(mask.bytes).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(Math.round(y * (info.height / 2000)) * info.width + Math.round(x * (info.width / 3000))) * info.channels];
    expect([new Set(data).size, at(30, 30), at(600, 400)]).toEqual([2, 0, 255]); // the box is 300..900 by 200..600 of the photo's own 3000 by 2000
  }, 60_000); // shrinking a noisy 6 MP photo took just over 5 s on CI

  test('turns a small photo with a rotation tag upright when asked, and sizes its mask to the upright photo', async () => {
    // 120 x 80 stored, orientation 6: the browser shows it 80 x 120, and the member paints a mask of that shape.
    const tagged = new Uint8Array(await sharp({ create: { width: 120, height: 80, channels: 3, background: '#336699' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer());
    const painted = new Uint8Array(await sharp({ create: { width: 80, height: 120, channels: 3, background: '#000000' } }).composite([{ input: { create: { width: 20, height: 20, channels: 3, background: '#ffffff' } }, left: 10, top: 10 }]).png().toBuffer());
    const files: Record<string, Uint8Array> = { photo: tagged, mask: painted };
    const db = { query: vi.fn(async (_sql: string, [id]: string[]) => ({ rows: [{ s3_key: id, mime: id === 'photo' ? 'image/jpeg' : 'image/png' }] })) } as never;
    const reader = assetReader(db, async (key) => files[key]!);
    expect(await reader('asset://photo')).toEqual({ bytes: tagged, contentType: 'image/jpeg' }); // as before, a small photo passes untouched
    const photo = await reader('asset://photo', { upright: true });
    const mask = await reader('asset://mask', { like: 'asset://photo' });
    const [p, m] = await Promise.all([sharp(photo.bytes).metadata(), sharp(mask.bytes).metadata()]);
    expect([photo.contentType, p.width, p.height, p.orientation ?? 1]).toEqual(['image/jpeg', 80, 120, 1]);
    expect([m.width, m.height]).toEqual([80, 120]); // not stretched to the stored 120 x 80
    const { data, info } = await sharp(mask.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([data[(20 * info.width + 20) * info.channels], data[(100 * info.width + 70) * info.channels]]).toEqual([255, 0]); // the painted square is where it was painted
    // An upright photo, with or without the option, is left as it is.
    expect(await assetReader(pool([asset]), read)('asset://a1', { upright: true })).toEqual({ bytes: small, contentType: 'image/png' });
  });

  test('passes a reference audio clip through untouched', async () => {
    const clip = new Uint8Array([0x49, 0x44, 0x33, 4, 0]);
    expect(await assetReader(pool([{ s3_key: 'assets/a1', mime: 'audio/mpeg' }]), async () => clip)('asset://a1')).toEqual({ bytes: clip, contentType: 'audio/mpeg' });
  });
});

describe('fitForInline', () => {
  test('passes a small image through untouched', async () => {
    expect(await fitForInline(small, 'image/png')).toEqual({ bytes: small, contentType: 'image/png' });
  });

  test('shrinks a large or oversized image to a JPEG of at most 2048 px and MAX_INLINE_BYTES', async () => {
    for (const big of [await png(2600, 1400, true), await png(3000, 400)]) {
      const out = await fitForInline(big, 'image/png');
      const meta = await sharp(out.bytes).metadata();
      expect([out.contentType, meta.format, out.bytes.byteLength <= MAX_INLINE_BYTES, Math.max(meta.width!, meta.height!) <= 2048]).toEqual(['image/jpeg', 'jpeg', true, true]);
    }
  }, 60_000);

  test('keeps the transparency of a large PNG with alpha (WebP)', async () => {
    const out = await fitForInline(await png(2600, 1400, true, true), 'image/png');
    const meta = await sharp(out.bytes).metadata();
    expect([out.contentType, meta.format, meta.hasAlpha, out.bytes.byteLength <= MAX_INLINE_BYTES]).toEqual(['image/webp', 'webp', true, true]);
  }, 60_000);

  test('refuses bytes that are not an image', async () => {
    await expect(fitForInline(new Uint8Array([1, 2, 3]), 'image/png')).rejects.toThrow();
  });
});
