// The seamless pattern's pipeline on raw RGB pictures made here, and its calls (three, or four without a motif photo) on a fake provider: no network, database or bucket.
import { randomBytes } from 'node:crypto';
import { FEATURE_PROMPTS, type ImageModelConfig } from '@cvs/core/models';
import type { ImageProvider, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import { ProviderHttpError } from '@cvs/core/providers/http';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { boxWeight, createSeamless, crossWeight, decode, description, FIX1, FIX2, MOTIF, type OutcomeStore, roll, SEAMLESS_JOB, seamlessTile, tileSide } from './seamless';

const N = 64;
const noise = () => randomBytes(N * N * 3);
const px = (raw: Buffer, x: number, y: number, n = N) => [...raw.subarray((y * n + x) * 3, (y * n + x) * 3 + 3)];
/** Within n/16 of a border: the margin both repairs leave as the rolled picture had it. */
const inMargin = (x: number, y: number, n = N) => Math.min(x, y, n - 1 - x, n - 1 - y) < n / 16;
const pixels = (n = N) => Array.from({ length: n * n }, (_, i) => [i % n, Math.floor(i / n)] as const);

describe('roll', () => {
  test('moves every pixel by the shift, wrapping round, and the opposite shift undoes it', () => {
    const a = noise();
    const r = roll(a, N, 5, -3);
    expect(pixels().filter(([x, y]) => px(r, (x + 5) % N, (y - 3 + N) % N).join() !== px(a, x, y).join())).toEqual([]);
    expect(roll(r, N, -5, 3).equals(a)).toBe(true);
    expect(roll(a, N, N, -2 * N).equals(a)).toBe(true); // whole turns change nothing
  });
});

describe('the repair weights', () => {
  test('are 0 within the margin of every border, at any size, so the borders stay those of the rolled picture', () => {
    for (const n of [N, 1024]) {
      for (const w of [crossWeight(n), boxWeight(n)]) expect(pixels(n).reduce((most, [x, y]) => (inMargin(x, y, n) ? Math.max(most, w(x, y)) : most), 0)).toBe(0);
    }
  });

  test("repaint the whole seam of the half roll: the cross where it reaches, and the boxes the rest once the quarter roll has moved it inside", () => {
    for (const n of [N, 1024]) {
      const [cross, boxes] = [crossWeight(n), boxWeight(n)];
      // The half roll's seam runs between columns n/2 - 1 and n/2 and between those rows, from border to border.
      const seam = Array.from({ length: n }, (_, v) => [[n / 2 - 1, v], [n / 2, v], [v, n / 2 - 1], [v, n / 2]]).flat();
      expect(seam.filter(([x, y]) => cross(x!, y!) < 1 && boxes((x! + n / 4) % n, (y! + n / 4) % n) < 1)).toEqual([]);
      expect(seam.filter(([x, y]) => cross(x!, y!) < 1).length).toBeGreaterThan(0); // the fade does leave pieces for the boxes
    }
  });

  test('works on whole pixels: the tile side is a multiple of 16', () => {
    expect([tileSide(1024), tileSide(2048), tileSide(1030), tileSide(8)]).toEqual([1024, 2048, 1024, 16]);
  });
});

describe('decode', () => {
  test('stretches an off-size, non-square or transparent picture to n x n RGB, transparency on white', async () => {
    // 70 x 50, the left half opaque red, the right half clear.
    const rgba = Buffer.alloc(70 * 50 * 4);
    for (let i = 0; i < 70 * 50; i++) if (i % 70 < 35) rgba.set([200, 10, 10, 255], i * 4);
    const half = await sharp(rgba, { raw: { width: 70, height: 50, channels: 4 } }).png().toBuffer();
    const raw = await decode(half, N);
    expect(raw.length).toBe(N * N * 3);
    expect([px(raw, 2, N / 2), px(raw, N - 3, N / 2)]).toEqual([[200, 10, 10], [255, 255, 255]]); // the opaque half kept, the clear half white
    const grey = await sharp(Buffer.alloc(30 * 30, 90), { raw: { width: 30, height: 30, channels: 1 } }).png().toBuffer();
    expect(px(await decode(grey, N), N / 2, N / 2)).toEqual([90, 90, 90]); // one channel in, three out
  });
});

describe('seamlessTile', () => {
  test('for any model pictures (noise), every pixel within the margin is the rolled source pixel, so the last column meets the first as two neighbours do', async () => {
    // A pattern where each pixel tells where it came from.
    const a = Buffer.alloc(N * N * 3);
    for (const [x, y] of pixels()) a.set([x * 4, y * 4, (x * 7 + y * 3) % 256], (y * N + x) * 3);
    const sent: Buffer[] = [];
    const answered: Buffer[] = [];
    const tile = await seamlessTile(a, N, async (_prompt, raw) => {
      sent.push(raw);
      answered.push(noise());
      return answered.at(-1)!;
    });
    const [r1, r2] = sent as [Buffer, Buffer];
    expect(r1.equals(roll(a, N, N / 2, N / 2))).toBe(true);
    const c1 = roll(r2, N, -N / 4, -N / 4); // the tile between the two repairs
    const cross = crossWeight(N);
    const margin = pixels().filter(([x, y]) => inMargin(x, y));
    expect(margin.filter(([x, y]) => px(tile, x, y).join() !== px(r2, x, y).join())).toEqual([]); // the last repair kept the rolled tile there
    expect(margin.filter(([x, y]) => px(c1, x, y).join() !== px(r1, x, y).join())).toEqual([]); // and so did the first
    // Where the first repair did not reach either, the pixel is the source's own, rolled by three quarters in all.
    const untouched = margin.filter(([x, y]) => cross((x + (3 * N) / 4) % N, (y + (3 * N) / 4) % N) === 0);
    expect(untouched.length).toBeGreaterThan(margin.length / 2);
    expect(untouched.filter(([x, y]) => px(tile, x, y).join() !== px(a, (x + N / 4) % N, (y + N / 4) % N).join())).toEqual([]);
    // Across the wrap: the last column and the first, the last row and the first, are neighbouring pixels of the one picture C1.
    for (let k = 0; k < N; k++) {
      const j = (k + (3 * N) / 4) % N;
      expect([px(tile, N - 1, k), px(tile, 0, k)]).toEqual([px(c1, (3 * N) / 4 - 1, j), px(c1, (3 * N) / 4, j)]);
      expect([px(tile, k, N - 1), px(tile, k, 0)]).toEqual([px(c1, j, (3 * N) / 4 - 1), px(c1, j, (3 * N) / 4)]);
    }
    expect(px(tile, N / 4, (3 * N) / 4)).toEqual(px(answered[1]!, N / 4, (3 * N) / 4)); // the inside does take the repairs
  });
});

describe('createSeamless', () => {
  const model: ImageModelConfig = { id: 'nb', provider: 'vertex', endpoint: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', ratios: ['auto', '1:1'], maxImages: 3, imagePrices: { '1K': '0.034' }, features: ['seamless_pattern'] };
  const req: ImageSubmitRequest = { model, prompt: 'the pattern', imageUrls: ['asset://motif'], ratio: '1:1', resolution: '1K', thinking: 'minimal' };
  const picture = async () => `data:image/png;base64,${(await sharp(noise(), { raw: { width: N, height: N, channels: 3 } }).png().toBuffer()).toString('base64')}`;
  const ok = async (): Promise<ProviderStatus> => ({ state: 'succeeded', outputUrl: await picture(), costUsd: 0.034, costSource: 'estimate' });
  const refused: ProviderStatus = { state: 'failed', error: 'vertex: HTTP 400 bad request', costUsd: 0, costSource: 'reported' };

  /** Like the bucket, in memory. */
  function memory(): OutcomeStore & { keys: Map<string, Uint8Array> } {
    const keys = new Map<string, Uint8Array>();
    return {
      keys,
      put: async (k, b) => void keys.set(k, b),
      get: async (k) => keys.get(k) ?? Promise.reject(new Error('NoSuchKey')),
      delete: async (k) => void keys.delete(k),
    };
  }

  /** A provider whose n-th call answers answers[n - 1]: an error its submit throws, or the status it reports at once, as the Vertex adapter does. */
  function fake(answers: (ProviderStatus | Error)[]) {
    const sent: ImageSubmitRequest[] = [];
    const released: string[] = [];
    const provider: ImageProvider = {
      async submit(r) {
        sent.push(r);
        const a = answers[sent.length - 1]!;
        if (a instanceof Error) throw a;
        return { providerJobId: `call-${sent.length}` };
      },
      status: async (job) => answers[Number(job.providerJobId.slice(5)) - 1] as ProviderStatus,
      cancel: async () => ({ supported: false }),
      release: async (job) => void released.push(job.providerJobId),
    };
    return { provider, sent, released };
  }
  const statusOf = (s: ReturnType<typeof createSeamless>, providerJobId: string) => s.status({ providerJobId, model, resolution: '1K' });
  const quick = (store = memory(), deadlineMs?: number) => createSeamless(store, [0, 0, 0], deadlineMs); // the 429 waits skipped
  const tooMany = () => new ProviderHttpError(429, '{}', 'vertex: HTTP 429 {}');

  test('throws a refusal of the first call (a 4xx, a 429) unchanged and keeps nothing: nothing was billed, so the worker releases or queues the job again', async () => {
    for (const status of [400, 429]) {
      const e = new ProviderHttpError(status, '{}', `vertex: HTTP ${status} {}`);
      const { provider, sent } = fake([e]);
      const store = memory();
      await expect(createSeamless(store).submit(provider, req)).rejects.toBe(e);
      expect([sent.length, store.keys.size]).toEqual([1, 0]);
    }
  });

  test('never throws a failure after the first call took: it ends failed at the exact cost of the calls billed, which settle books as it is', async () => {
    const blocked: ProviderStatus = { state: 'failed', error: 'vertex returned no image: a safety block', costUsd: 0.034, costSource: 'estimate' }; // a 200 without an image is billed
    const cases: [string, (ProviderStatus | Error)[], RegExp, number][] = [
      ['the first call answered a refusal (unbilled)', [refused], /after 1 of 3 calls: vertex: HTTP 400/, 0],
      ['the first call was blocked for safety (billed)', [blocked], /after 1 of 3 calls: vertex returned no image/, 0.034],
      ['the second call answered a refusal', [await ok(), refused], /after 2 of 3 calls: vertex: HTTP 400/, 0.034],
      ['the second call stayed refused with 429 through every retry', [await ok(), tooMany(), tooMany(), tooMany(), tooMany()], /after 1 of 3 calls: vertex: HTTP 429/, 0.034],
      ['the third call answered a refusal', [await ok(), await ok(), refused], /after 3 of 3 calls: vertex: HTTP 400/, 0.068],
      ['the second call was queued, not answered (counted at its estimate)', [await ok(), { state: 'queued' }], /after 2 of 3 calls: Nano Banana 2.1 queued the call/, 0.068],
    ];
    for (const [what, answers, error, cost] of cases) {
      const s = quick();
      const { providerJobId } = await s.submit(fake(answers).provider, req);
      const st = await statusOf(s, providerJobId);
      expect(st, what).toMatchObject({ state: 'failed', error: expect.stringMatching(error), exactCost: true });
      expect((st as { costUsd: number }).costUsd, what).toBeCloseTo(cost, 10);
    }
  });

  test('sends call 2 or 3 again after a 429, up to three times within the deadline, but never a 4xx or call 1', async () => {
    const retried = fake([await ok(), tooMany(), tooMany(), await ok(), tooMany(), await ok()]);
    const s = quick();
    const { providerJobId } = await s.submit(retried.provider, req);
    expect(retried.sent.map((r) => r.prompt)).toEqual(['the pattern', FIX1, FIX1, FIX1, FIX2, FIX2]);
    expect(await statusOf(s, providerJobId)).toMatchObject({ state: 'succeeded' });
    // Past the deadline no retry starts; a 400 is never sent again.
    for (const [answers, deadline, sends] of [[[await ok(), tooMany(), await ok()], 0, 2], [[await ok(), new ProviderHttpError(400, '{}', 'vertex: HTTP 400 {}'), await ok()], undefined, 2]] as const) {
      const once = fake([...answers]);
      const t = quick(memory(), deadline);
      expect(await statusOf(t, (await t.submit(once.provider, req)).providerJobId)).toMatchObject({ state: 'failed', exactCost: true });
      expect(once.sent).toHaveLength(sends);
    }
    const first = fake([tooMany(), await ok()]);
    await expect(quick().submit(first.provider, req)).rejects.toBeInstanceOf(ProviderHttpError);
    expect(first.sent).toHaveLength(1);
  });

  test("sends the job's prompt and motif, then each rolled tile inline with its repair, all at 1:1, and keeps one square PNG at the three calls summed", async () => {
    const { provider, sent, released } = fake([await ok(), await ok(), await ok()]);
    const store = memory();
    const s = createSeamless(store);
    const { providerJobId } = await s.submit(provider, req);
    expect(providerJobId.startsWith(SEAMLESS_JOB)).toBe(true);
    expect(sent.map((r) => [r.prompt, r.ratio, r.resolution, r.thinking])).toEqual([['the pattern', '1:1', '1K', 'minimal'], [FIX1, '1:1', '1K', 'minimal'], [FIX2, '1:1', '1K', 'minimal']]);
    expect(sent[0]!.imageUrls).toEqual(['asset://motif']);
    for (const r of sent.slice(1)) expect(r.imageUrls).toEqual([expect.stringMatching(/^data:image\/(png|jpeg);base64,/)]);
    expect(released).toEqual(['call-1', 'call-2', 'call-3']);
    const st = (await statusOf(s, providerJobId)) as Extract<ProviderStatus, { state: 'succeeded' }>;
    expect([st.state, st.costSource]).toEqual(['succeeded', 'estimate']);
    expect(st.costUsd).toBeCloseTo(0.102, 10);
    expect(await sharp(Buffer.from(st.outputUrl.replace(/^data:image\/png;base64,/, ''), 'base64')).metadata()).toMatchObject({ format: 'png', width: N, height: N });
    // Another worker finds it in the store after a restart; once released it is gone, and a status then reports it lost at the price of one image.
    const next = createSeamless(store);
    expect(await statusOf(next, providerJobId)).toEqual(st);
    await next.release({ providerJobId, model, resolution: '1K' });
    expect(store.keys.size).toBe(0);
    const lost = await statusOf(createSeamless(store), providerJobId);
    expect(lost).toMatchObject({ state: 'failed', error: 'the seamless pattern was lost when the worker restarted', costSource: 'estimate', exactCost: true });
    expect((lost as { costUsd: number }).costUsd).toBeCloseTo(0.102, 10); // all three calls were billed
  });

  describe('without a motif photo', () => {
    const written = `${FEATURE_PROMPTS.seamless_pattern}. hoa cúc vàng nhỏ trên nền xanh navy`;
    const bare: ImageSubmitRequest = { ...req, prompt: written, imageUrls: [] };

    test('asks for five to eight different, separate motifs in English, with the description after it', () => {
      expect(MOTIF).toMatch(/^[ -~]+$/);
      expect(MOTIF).not.toMatch(/\.$/);
      for (const kept of ['five to eight different motifs', 'vary in pose, size and angle', 'each whole and separate', 'scattered loosely', 'plain background', 'no pattern, no repetition', 'no text, no border, no frame']) expect(MOTIF).toContain(kept);
      expect(description(written)).toBe('hoa cúc vàng nhỏ trên nền xanh navy');
      expect(description('the pattern')).toBe('the pattern'); // a prompt without the instruction is taken whole
    });

    test('draws the motif first, then the pattern from it, and keeps the tile at the four calls summed', async () => {
      const { provider, sent, released } = fake([await ok(), await ok(), await ok(), await ok()]);
      const s = createSeamless(memory());
      const { providerJobId } = await s.submit(provider, bare);
      expect(sent.map((r) => [r.prompt, r.ratio, r.resolution, r.thinking])).toEqual([
        [`${MOTIF}. hoa cúc vàng nhỏ trên nền xanh navy`, '1:1', '1K', 'minimal'],
        [written, '1:1', '1K', 'minimal'],
        [FIX1, '1:1', '1K', 'minimal'],
        [FIX2, '1:1', '1K', 'minimal'],
      ]);
      expect(sent[0]!.imageUrls).toEqual([]);
      for (const r of sent.slice(1)) expect(r.imageUrls).toEqual([expect.stringMatching(/^data:image\/(png|jpeg);base64,/)]);
      expect(released).toEqual(['call-1', 'call-2', 'call-3', 'call-4']);
      const st = (await statusOf(s, providerJobId)) as Extract<ProviderStatus, { state: 'succeeded' }>;
      expect(st.state).toBe('succeeded');
      expect(st.costUsd).toBeCloseTo(0.136, 10);
    });

    test('throws a refusal of the motif call unchanged, retries a 429 on the pattern call, and fails a later refusal at the exact cost of four calls', async () => {
      for (const status of [400, 429]) {
        const e = new ProviderHttpError(status, '{}', `vertex: HTTP ${status} {}`);
        const { provider, sent } = fake([e]);
        const store = memory();
        await expect(createSeamless(store).submit(provider, bare)).rejects.toBe(e);
        expect([sent.length, store.keys.size]).toEqual([1, 0]);
      }
      const retried = fake([await ok(), tooMany(), await ok(), await ok(), await ok()]);
      const r = quick();
      expect(await statusOf(r, (await r.submit(retried.provider, bare)).providerJobId)).toMatchObject({ state: 'succeeded' });
      expect(retried.sent.map((x) => x.prompt)).toEqual([`${MOTIF}. hoa cúc vàng nhỏ trên nền xanh navy`, written, written, FIX1, FIX2]);
      const s = quick();
      const st = await statusOf(s, (await s.submit(fake([await ok(), refused]).provider, bare)).providerJobId);
      expect(st).toMatchObject({ state: 'failed', error: expect.stringMatching(/after 2 of 4 calls: vertex: HTTP 400/), exactCost: true });
      expect((st as { costUsd: number }).costUsd).toBeCloseTo(0.034, 10);
    });
  });
});
