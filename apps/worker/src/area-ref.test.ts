import type { ImageModelConfig } from '@cvs/core/models';
import type { ImageProvider, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import sharp from 'sharp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AREA_REF_ENDPOINT, AREA_REF_JOB, blankPainted, createAreaRef, cropBox, cropForModel, parseAreaRefId, pasteBack } from './area-ref';

const W = 400;
const H = 300;
/** A grey mask, w x h, white inside [x0, x1) x [y0, y1). */
const maskRaw = (x0: number, y0: number, x1: number, y1: number, w = W, h = H) => {
  const m = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) m.fill(255, y * w + x0, y * w + x1);
  return m;
};
const png = (raw: Uint8Array, w: number, h: number, channels: 1 | 3) => sharp(Buffer.from(raw), { raw: { width: w, height: h, channels } }).png().toBuffer();
const solid = (w: number, h: number, rgb: [number, number, number]) => sharp({ create: { width: w, height: h, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();
const near = (got: number[], want: number[]) => got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(4));
/** The model's answer for the mask 150..250 x 100..200 (crop 118..282 x 68..232) at twice the crop's size: `margin` around, `inside` on the painted square. */
const modelOut = (margin: [number, number, number], inside: [number, number, number]) =>
  sharp({ create: { width: 328, height: 328, channels: 3, background: { r: margin[0], g: margin[1], b: margin[2] } } })
    .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: { r: inside[0], g: inside[1], b: inside[2] } } }, left: 64, top: 64 }])
    .png()
    .toBuffer();
const rawOf = async (bytes: Uint8Array) => sharp(bytes).raw().toBuffer({ resolveWithObject: true });

describe('cropBox', () => {
  test('is null with nothing painted', () => {
    expect(cropBox(new Uint8Array(W * H).fill(127), W, H)).toBeNull();
  });

  test('frames the painted area with a quarter of its longer side, at least 32 px, within the photo', () => {
    // Painted 200..280 x 100..140: longer side 80, so the margin is the 32 px floor.
    expect(cropBox(maskRaw(200, 100, 280, 140), W, H)).toEqual({ left: 168, top: 68, width: 144, height: 104 });
    // Painted 100..300 x 100..200: a 50 px margin, cut at the photo's edges.
    expect(cropBox(maskRaw(100, 100, 300, 200), W, H)).toEqual({ left: 50, top: 50, width: 300, height: 200 });
    expect(cropBox(maskRaw(0, 0, 10, 10), W, H)).toEqual({ left: 0, top: 0, width: 42, height: 42 });
  });
});

describe('pasteBack', () => {
  test('keeps every pixel away from the painted area and puts the model’s crop inside it, wherever the model answered at its own size', async () => {
    const photo = await solid(W, H, [200, 30, 30]);
    const mask = await png(maskRaw(150, 100, 250, 200), W, H, 1);
    const out = await modelOut([200, 30, 30], [10, 220, 10]); // the model's own size, scaled back to the crop
    const { data, info } = await rawOf(await pasteBack(photo, mask, out));
    expect([info.width, info.height, info.channels]).toEqual([W, H, 4]);
    const at = (x: number, y: number) => [...data.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)];
    near(at(200, 150), [10, 220, 10]); // inside (the blurred mask peaks a few levels under 255)
    expect(at(10, 10)).toEqual([200, 30, 30]); // outside the crop
    expect(at(140, 150)).toEqual([200, 30, 30]); // in the crop's margin, past the soft edge
    const edge = at(150, 150); // on the painted edge: a blend
    expect(edge[0]).toBeGreaterThan(10);
    expect(edge[0]).toBeLessThan(200);
  });

  test('keeps a transparent photo transparent outside the fix, and the fix opaque', async () => {
    const clear = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 20, g: 30, b: 40, alpha: 0 } } }).png().toBuffer();
    const { data } = await rawOf(await pasteBack(clear, await png(maskRaw(150, 100, 250, 200), W, H, 1), await solid(64, 64, [10, 220, 10])));
    const at = (x: number, y: number) => [...data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
    expect(at(5, 5)).toEqual([20, 30, 40, 0]); // untouched
    expect(at(200, 150)[3]).toBeGreaterThanOrEqual(250); // painted: the model's crop, opaque
    // On the soft edge the colour is the crop's, only less opaque: the transparent pixels' hidden RGB adds no dark fringe.
    const edge = at(149, 150);
    expect(edge[3]).toBeGreaterThan(0);
    expect(edge[3]).toBeLessThan(250);
    near(edge.slice(0, 3), [10, 220, 10]);
  });

  test('carries the photo’s tone into the fix: a model crop a few levels lighter on its margin is shifted back, at most 32 levels', async () => {
    const mask = await png(maskRaw(150, 100, 250, 200), W, H, 1);
    const paste = async (margin: number) => {
      const { data } = await rawOf(await pasteBack(await solid(W, H, [180, 180, 180]), mask, await modelOut([margin, margin, margin], [60, 60, 200])));
      return (x: number, y: number) => [...data.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)];
    };
    const lighter = await paste(192); // Seedream's drift: the whole crop 12 levels lighter
    near(lighter(200, 150), [48, 48, 188]);
    expect(lighter(140, 150)).toEqual([180, 180, 180]); // the margin stays the photo's
    near((await paste(100))(200, 150), [92, 92, 232]); // 80 levels off is no drift: only 32 of it is taken back
  });

  test('refuses a mask with nothing painted', async () => {
    await expect(pasteBack(await solid(W, H, [0, 0, 0]), await solid(W, H, [0, 0, 0]), await solid(8, 8, [0, 0, 0]))).rejects.toThrow('no painted area');
  });
});

test('cropForModel sends only the framed part of the photo, from a grey or an RGBA mask at another size', async () => {
  const size = async (url: string) => (({ info }) => [info.width, info.height])(await rawOf(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')));
  const photo = await solid(W, H, [1, 2, 3]);
  expect(await size(await cropForModel(photo, await png(maskRaw(200, 100, 280, 140), W, H, 1)))).toEqual([144, 104]);
  // The painter's canvas: RGBA at half size, white strokes, transparent elsewhere.
  const half = maskRaw(100, 50, 140, 70, W / 2, H / 2);
  const rgba = Buffer.alloc((W / 2) * (H / 2) * 4);
  half.forEach((v, i) => rgba.fill(v, i * 4, i * 4 + 4));
  const canvas = await sharp(rgba, { raw: { width: W / 2, height: H / 2, channels: 4 } }).png().toBuffer();
  expect(await size(await cropForModel(photo, canvas))).toEqual([144, 104]);
});

test('cropForModel blanks the painted area with the fabric around it, so the model never sees the wrong print', async () => {
  // A light grey shirt (W x H) with a black print on 150..250 x 100..200, painted over exactly.
  const shirt = Buffer.alloc(W * H * 3, 200);
  for (let y = 120; y < 180; y++) for (let x = 170; x < 230; x++) shirt.fill(0, (y * W + x) * 3, (y * W + x) * 3 + 3);
  const url = await cropForModel(await png(shirt, W, H, 3), await png(maskRaw(150, 100, 250, 200), W, H, 1));
  const { data, info } = await rawOf(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  expect([info.width, info.height]).toEqual([164, 164]); // the crop 118..282 x 68..232
  const at = (x: number, y: number) => [...data.subarray(((y - 68) * info.width + (x - 118)) * info.channels, ((y - 68) * info.width + (x - 118)) * info.channels + 3)];
  near(at(200, 150), [200, 200, 200]); // where the print was: the fabric
  near(at(175, 125), [200, 200, 200]);
  expect(at(125, 75)).toEqual([200, 200, 200]); // the margin is the photo's own
});

test('blankPainted handles a crop longer than 8000 px (blur sigma within the sharp limit)', async () => {
  const box = { left: 0, top: 0, width: 9000, height: 2 };
  const grey = new Uint8Array(9000 * 2);
  grey.fill(255, 1500, 7500);
  const rgb = Buffer.alloc(9000 * 2 * 3, 120);
  await blankPainted(rgb, grey, box, 9000);
  near([...rgb.subarray(3000 * 3, 3000 * 3 + 3)], [120, 120, 120]);
});

test('parseAreaRefId reads the photo, mask and fal ids back, fal’s own colons included', () => {
  expect(parseAreaRefId(`${AREA_REF_JOB}p:m:acct:team|abc`)).toEqual({ photo: 'p', mask: 'm', fal: 'acct:team|abc' });
  expect(parseAreaRefId('abc')).toBeUndefined();
  expect(parseAreaRefId(`${AREA_REF_JOB}p:m`)).toBeUndefined();
});

describe('createAreaRef', () => {
  const model = { id: 'bria-genfill', provider: 'fal', endpoint: 'fal-ai/bria/genfill', imagePrices: { '1K': 0.04 } } as unknown as ImageModelConfig;
  const req: ImageSubmitRequest = { model, prompt: 'logo VET', imageUrls: ['asset://p', 'asset://m', 'asset://r'], ratio: 'auto', resolution: '1K' };
  afterEach(() => vi.unstubAllGlobals());

  const setup = async (answer: ProviderStatus) => {
    const assets: Record<string, Uint8Array> = { p: await solid(W, H, [200, 30, 30]), m: await png(maskRaw(150, 100, 250, 200), W, H, 1) };
    const sent: ImageSubmitRequest[] = [];
    const polled: string[] = [];
    const fal: ImageProvider = {
      submit: async (r) => (sent.push(r), { providerJobId: 'acct:team|req-1' }),
      status: async (job) => (polled.push(`${job.model.endpoint} ${job.providerJobId}`), answer),
      cancel: async () => ({ supported: false }),
    };
    const reads: string[] = [];
    const ref = createAreaRef(fal, async (id) => (reads.push(id), assets[id]!));
    return { ref, sent, polled, reads };
  };

  test('sends Seedream the crop and the reference with the fixed instruction, and keeps the photo and mask in its id', async () => {
    const { ref, sent } = await setup({ state: 'queued' });
    const send = await ref.prepare(req, ['p', 'm', 'r']);
    expect(sent).toHaveLength(0); // preparing reads and crops; only send() calls fal
    const { providerJobId } = await send();
    expect(providerJobId).toBe(`${AREA_REF_JOB}p:m:acct:team|req-1`);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.model.endpoint).toBe(AREA_REF_ENDPOINT);
    expect(sent[0]!.imageUrls[0]).toMatch(/^data:image\/png;base64,/);
    expect(sent[0]!.imageUrls[1]).toBe('asset://r');
    expect(sent[0]!.prompt).toMatch(/^Image 1 is a close crop.*\. logo VET$/);
    expect(sent[0]!.model.imagePrices).toEqual({ '1K': 0.04 }); // the row's price stays
  });

  test('refuses without a reference, or with an unreadable photo, while preparing, before any call', async () => {
    const { ref, sent } = await setup({ state: 'queued' });
    await expect(ref.prepare(req, ['p', 'm'])).rejects.toThrow('takes the photo, its mask and the reference');
    await expect(ref.prepare(req, ['missing', 'm', 'r'])).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  test('passes fal’s waiting and failed states on, polling fal’s own id on Seedream', async () => {
    const failed: ProviderStatus = { state: 'failed', error: 'nsfw', costUsd: 0, costSource: 'reported' };
    const { ref, polled } = await setup(failed);
    const job = { providerJobId: `${AREA_REF_JOB}p:m:acct:team|req-1`, model, resolution: '1K' };
    expect(await ref.status(job)).toEqual(failed);
    expect(polled).toEqual([`${AREA_REF_ENDPOINT} acct:team|req-1`]);
  });

  test('pastes the crop back once fal succeeded, once, at fal’s cost', async () => {
    const crop = await modelOut([200, 30, 30], [10, 220, 10]);
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(crop)));
    const { ref, reads } = await setup({ state: 'succeeded', outputUrl: 'https://fal.media/x.png', costUsd: 0.04, costSource: 'estimate' });
    const job = { providerJobId: `${AREA_REF_JOB}p:m:acct:team|req-1`, model, resolution: '1K' };
    const s = await ref.status(job);
    expect(s).toMatchObject({ state: 'succeeded', costUsd: 0.04, costSource: 'estimate' });
    const out = s.state === 'succeeded' ? s.outputUrl : '';
    const { data } = await rawOf(Buffer.from(out.slice(out.indexOf(',') + 1), 'base64'));
    near([...data.subarray((150 * W + 200) * 4, (150 * W + 200) * 4 + 3)], [10, 220, 10]);
    expect(await ref.status(job)).toBe(s); // kept: a second poll neither downloads nor pastes again
    expect(reads).toEqual(['p', 'm']);
    await ref.release(job);
  });

  test('a download that fails throws, so the next poll tries again and pastes', async () => {
    const crop = await solid(300, 300, [10, 220, 10]);
    let calls = 0;
    vi.stubGlobal('fetch', async () => (++calls === 1 ? new Response('busy', { status: 503 }) : new Response(new Uint8Array(crop))));
    const { ref } = await setup({ state: 'succeeded', outputUrl: 'https://fal.media/x.png', costUsd: 0.04, costSource: 'estimate' });
    const job = { providerJobId: `${AREA_REF_JOB}p:m:r1`, model, resolution: '1K' };
    await expect(ref.status(job)).rejects.toThrow('HTTP 503');
    expect(await ref.status(job)).toMatchObject({ state: 'succeeded', costUsd: 0.04 });
    expect(calls).toBe(2);
  });

  test('a crop that is not an image fails the job at fal’s cost, once', async () => {
    vi.stubGlobal('fetch', async () => new Response('not an image'));
    const { ref } = await setup({ state: 'succeeded', outputUrl: 'https://fal.media/x.png', costUsd: 0.04, costSource: 'estimate' });
    const job = { providerJobId: `${AREA_REF_JOB}p:m:r1`, model, resolution: '1K' };
    const s = await ref.status(job);
    expect(s).toMatchObject({ state: 'failed', costUsd: 0.04, error: expect.stringContaining('could not be pasted back') });
    expect(await ref.status(job)).toBe(s);
  });
});