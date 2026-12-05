import type { ImageModelConfig } from '@cvs/core/models';
import type { ImageProvider, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import sharp from 'sharp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { areaWords, containUv, createPrintTrue, keyMask, parsePrintTrueId, PRINT_TRUE_JOB, printTrue } from './print-true';

type Rgb = [number, number, number];
const S = 200;
/** An S x S grey scene with `paint` filling some pixels (x, y) with a colour, as a PNG. */
const scene = (paint: (x: number, y: number) => Rgb | undefined) => {
  const raw = Buffer.alloc(S * S * 3, 128);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const c = paint(x, y);
      if (c) raw.set(c, (y * S + x) * 3);
    }
  return sharp(raw, { raw: { width: S, height: S, channels: 3 } }).png().toBuffer();
};
const GREEN: Rgb = [0, 200, 0];
const inSquare = (x: number, y: number) => x >= 50 && x < 150 && y >= 50 && y < 150;
/** A 100 x 100 design in four colours: red top left, blue top right, yellow bottom left, black bottom right. */
const quadrants = () => {
  const raw = Buffer.alloc(100 * 100 * 3);
  for (let y = 0; y < 100; y++)
    for (let x = 0; x < 100; x++) raw.set(y < 50 ? (x < 50 ? [220, 0, 0] : [0, 0, 220]) : x < 50 ? [230, 230, 0] : [0, 0, 0], (y * 100 + x) * 3);
  return sharp(raw, { raw: { width: 100, height: 100, channels: 3 } }).png().toBuffer();
};
const pixel = async (png: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
};
const near = (got: number[], want: number[], tol = 12) => got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(tol));

describe('keyMask', () => {
  test('takes the largest green area with its holes filled, not a stray green speck', async () => {
    const png = await scene((x, y) => (inSquare(x, y) ? (x > 90 && x < 110 && y > 90 && y < 110 ? [250, 250, 250] : GREEN) : x < 5 && y < 5 ? GREEN : undefined));
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const m = keyMask({ data, width: info.width, height: info.height });
    expect(m[100 * S + 100]).toBe(1); // the highlight inside
    expect(m[60 * S + 60]).toBe(1);
    expect(m[2 * S + 2]).toBe(0); // the speck
    expect(m[20 * S + 100]).toBe(0);
  });

  test('keeps something standing on the area (a big hole) out of it, and takes both halves of an area a dark fold cuts in two', async () => {
    const table = await scene((x, y) => (inSquare(x, y) ? (x >= 80 && x < 120 && y >= 80 && y < 120 ? [110, 70, 40] : GREEN) : undefined));
    let { data, info } = await sharp(table).raw().toBuffer({ resolveWithObject: true });
    expect(keyMask({ data, width: info.width, height: info.height })[100 * S + 100]).toBe(0); // 16% of the area
    const folded = await scene((x, y) => (inSquare(x, y) ? (x >= 98 && x < 102 ? [20, 30, 20] : GREEN) : undefined));
    ({ data, info } = await sharp(folded).raw().toBuffer({ resolveWithObject: true }));
    const m = keyMask({ data, width: info.width, height: info.height });
    expect([m[100 * S + 60], m[100 * S + 140]]).toEqual([1, 1]);
  });
});

describe('printTrue', () => {
  test('prints the design file into the green square, corner to corner, and leaves the rest of the scene', async () => {
    const out = await printTrue(await scene((x, y) => (inSquare(x, y) ? GREEN : undefined)), await quadrants(), { shape: 'quad' });
    near(await pixel(out, 70, 70), [220, 0, 0]);
    near(await pixel(out, 130, 70), [0, 0, 220]);
    near(await pixel(out, 70, 130), [230, 230, 0]);
    near(await pixel(out, 130, 130), [0, 0, 0]);
    near(await pixel(out, 20, 20), [128, 128, 128], 0);
  });

  test('shades the print by the green: a half as bright green prints the design half as bright', async () => {
    const white = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const out = await printTrue(await scene((x, y) => (inSquare(x, y) ? (x < 100 ? [0, 100, 0] : GREEN) : undefined)), white, { shape: 'quad', displace: 3 });
    near(await pixel(out, 75, 100), [128, 128, 128]);
    near(await pixel(out, 125, 100), [255, 255, 255]);
  });

  test('maps an ellipse with the design upright: its top left quarter stays top left', async () => {
    const out = await printTrue(await scene((x, y) => (((x - 100) / 80) ** 2 + ((y - 100) / 50) ** 2 <= 1 ? GREEN : undefined)), await quadrants(), { shape: 'ellipse' });
    near(await pixel(out, 70, 85), [220, 0, 0]);
    near(await pixel(out, 130, 115), [0, 0, 0]);
  });

  test('leaves green away from the print area as it is, and only despills its rim', async () => {
    const out = await printTrue(await scene((x, y) => (inSquare(x, y) ? GREEN : x >= 5 && x < 15 && y >= 5 && y < 15 ? [30, 100, 40] : undefined)), await quadrants(), { shape: 'quad' });
    near(await pixel(out, 10, 10), [30, 100, 40], 0);
  });

  test('fills an area within 20% of the design’s proportions edge to edge, as that area seen in perspective', async () => {
    const out = await printTrue(await scene((x, y) => (x >= 50 && x < 150 && y >= 55 && y < 145 ? GREEN : undefined)), await quadrants(), { shape: 'quad' });
    near(await pixel(out, 70, 58), [220, 0, 0]); // no white band along the top
  });

  test('refuses a rotated area whose corners repeat, rather than printing NaNs', async () => {
    const diamond = await scene((x, y) => (Math.abs(x - 100) + Math.abs(y - 100) <= 50 ? GREEN : undefined));
    await expect(printTrue(diamond, await quadrants(), { shape: 'quad' })).rejects.toThrow('no clear four corners');
  });

  test('refuses a scene whose painted green is left partly outside the area, rather than delivering a green patch', async () => {
    const two = await scene((x, y) => (inSquare(x, y) || (x >= 160 && x < 172 && y >= 10 && y < 22) ? GREEN : undefined)); // 144 px: under SPLIT of the area, over 0.3% of the picture
    await expect(printTrue(two, await quadrants(), { shape: 'quad' })).rejects.toThrow('cut off');
  });

  test('prints a design far bigger than the area from a filtered copy: thin lines read as grey, not dropped', async () => {
    const lines = Buffer.alloc(2000 * 2000 * 3, 255);
    for (let x = 0; x < 2000; x += 5) for (let y = 0; y < 2000; y++) lines.set([0, 0, 0], (y * 2000 + x) * 3);
    const design = await sharp(lines, { raw: { width: 2000, height: 2000, channels: 3 } }).png().toBuffer();
    const out = await printTrue(await scene((x, y) => (inSquare(x, y) ? GREEN : undefined)), design, { shape: 'quad' });
    const row = await Promise.all([60, 75, 90, 105, 120, 135].map((x) => pixel(out, x, 100)));
    for (const [r] of row) {
      expect(r).toBeGreaterThan(150); // about 80% white
      expect(r).toBeLessThan(240);
    }
  });

  test('takes the painted green as the area even beside a bigger plant-green object, which it leaves as it is', async () => {
    const plant = await scene((x, y) => (x >= 100 && x < 180 && y >= 100 && y < 180 ? GREEN : x >= 5 && x < 95 && y >= 5 && y < 95 ? [30, 100, 40] : undefined));
    const out = await printTrue(plant, await quadrants(), { shape: 'quad' });
    near(await pixel(out, 50, 50), [30, 100, 40], 0);
    near(await pixel(out, 115, 115), [220, 0, 0]);
  });

  test('prints a transparent design’s edge without a dark fringe', async () => {
    const raw = Buffer.alloc(100 * 100 * 4); // left half opaque white, right half transparent black
    for (let y = 0; y < 100; y++) for (let x = 0; x < 50; x++) raw.set([255, 255, 255, 255], (y * 100 + x) * 4);
    const design = await sharp(raw, { raw: { width: 100, height: 100, channels: 4 } }).png().toBuffer();
    const out = await printTrue(await scene((x, y) => (inSquare(x, y) ? GREEN : undefined)), design, { shape: 'quad' });
    for (let x = 95; x <= 105; x++) near(await pixel(out, x, 100), [255, 255, 255], 6);
  });

  test('refuses a scene with no green print area', async () => {
    await expect(printTrue(await scene(() => undefined), await quadrants(), { shape: 'quad' })).rejects.toThrow('no green print area');
  });
});

describe('containUv', () => {
  test('fits the whole design at its own proportions, centered', () => {
    expect(containUv([0.5, 0.5], 1, 2)).toEqual([0.5, 0.5]);
    expect(containUv([0, 0.25], 1, 2)).toEqual([0, 0]); // a wide design on a square area fills its width, from a quarter down
    expect(containUv([0.25, 1], 1, 0.5)).toEqual([0, 1]); // a tall one fills its height, from a quarter across
  });
});

describe('areaWords', () => {
  test('names the nearest print ratio', () => {
    expect(areaWords(1.02)).toBe('square');
    expect(areaWords(1.34)).toBe('4:3 landscape');
    expect(areaWords(0.75)).toBe('3:4 portrait');
    expect(areaWords(2.1)).toBe('2:1 landscape');
  });
});

describe('createPrintTrue', () => {
  const model = { id: 'nano-banana-2.1-vertex', provider: 'vertex', endpoint: 'gemini', imagePrices: { '1K': 0.034 } } as unknown as ImageModelConfig;
  const req: ImageSubmitRequest = { model, prompt: 'Make a realistic product photo of a round rug', imageUrls: ['asset://d'], ratio: '1:1', resolution: '1K' };
  afterEach(() => vi.unstubAllGlobals());

  const setup = async (answer: ProviderStatus) => {
    const sent: ImageSubmitRequest[] = [];
    const polled: string[] = [];
    const released: string[] = [];
    const provider: ImageProvider = {
      submit: async (r) => (sent.push(r), { providerJobId: 'acct:a|op-1' }),
      status: async (job) => (polled.push(job.providerJobId), answer),
      cancel: async () => ({ supported: false }),
      release: async (job) => void released.push(job.providerJobId),
    };
    const design = await quadrants();
    const pt = createPrintTrue(provider, async (id) => (id === 'd' ? design : Promise.reject(new Error('asset not found'))));
    return { pt, sent, polled, released };
  };

  test('asks for the scene alone, its print area green and in the design’s proportions, and keeps the design and product in its id', async () => {
    const { pt, sent } = await setup({ state: 'queued' });
    const { prompt, send } = await pt.prepare(req, 'd', 'canvas');
    expect(sent).toHaveLength(0);
    const { providerJobId } = await send();
    expect(sent[0]!.prompt).toBe(prompt); // the prompt the job keeps as the one sent
    expect(providerJobId).toBe(`${PRINT_TRUE_JOB}d:canvas:acct:a|op-1`);
    expect(parsePrintTrueId(providerJobId)).toEqual({ design: 'd', product: 'canvas', inner: 'acct:a|op-1' });
    expect(sent[0]!.imageUrls).toEqual([]); // the model never sees the design, so it cannot redraw it
    expect(sent[0]!.prompt).toMatch(/square stretched canvas.*chroma-key green/);
    expect(sent[0]!.model).toBe(model);
  });

  test('refuses a product it does not print, or an unreadable design, before any call', async () => {
    const { pt, sent } = await setup({ state: 'queued' });
    await expect(pt.prepare(req, 'd', 'mug')).rejects.toThrow('not printed from the design file');
    await expect(pt.prepare(req, 'd', 'constructor')).rejects.toThrow('not printed from the design file');
    await expect(pt.prepare(req, 'missing', 'canvas')).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  test('passes the call’s waiting state on, polling its own id', async () => {
    const { pt, polled } = await setup({ state: 'running' });
    expect(await pt.status({ providerJobId: `${PRINT_TRUE_JOB}d:canvas:acct:a|op-1`, model, resolution: '1K' })).toEqual({ state: 'running' });
    expect(polled).toEqual(['acct:a|op-1']);
  });

  test('prints the design once the scene is drawn, once, at the call’s cost, and releases the call', async () => {
    const drawn = await scene((x, y) => (inSquare(x, y) ? GREEN : undefined));
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(drawn)));
    const { pt, released } = await setup({ state: 'succeeded', outputUrl: 'https://vertex/x.png', costUsd: 0.034, costSource: 'reported' });
    const job = { providerJobId: `${PRINT_TRUE_JOB}d:canvas:acct:a|op-1`, model, resolution: '1K' };
    const s = await pt.status(job);
    expect(s).toMatchObject({ state: 'succeeded', costUsd: 0.034, costSource: 'reported' });
    const out = s.state === 'succeeded' ? s.outputUrl : '';
    near(await pixel(Buffer.from(out.slice(out.indexOf(',') + 1), 'base64'), 70, 70), [220, 0, 0]);
    expect(await pt.status(job)).toBe(s);
    await pt.release(job);
    expect(released).toEqual(['acct:a|op-1']);
  });

  test('a scene with no green print area fails the job at the call’s cost', async () => {
    const drawn = await scene(() => undefined);
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(drawn)));
    const { pt } = await setup({ state: 'succeeded', outputUrl: 'https://vertex/x.png', costUsd: 0.034, costSource: 'reported' });
    const s = await pt.status({ providerJobId: `${PRINT_TRUE_JOB}d:round-rug:op-2`, model, resolution: '1K' });
    expect(s).toMatchObject({ state: 'failed', costUsd: 0.034, error: expect.stringContaining('no green print area') });
  });

  test('a download that fails throws, so the next poll tries again', async () => {
    const drawn = await scene((x, y) => (inSquare(x, y) ? GREEN : undefined));
    let calls = 0;
    vi.stubGlobal('fetch', async () => (++calls === 1 ? new Response('busy', { status: 503 }) : new Response(new Uint8Array(drawn))));
    const { pt } = await setup({ state: 'succeeded', outputUrl: 'https://vertex/x.png', costUsd: 0.034, costSource: 'reported' });
    const job = { providerJobId: `${PRINT_TRUE_JOB}d:tshirt:op-3`, model, resolution: '1K' };
    await expect(pt.status(job)).rejects.toThrow('HTTP 503');
    expect(await pt.status(job)).toMatchObject({ state: 'succeeded' });
  });
});
