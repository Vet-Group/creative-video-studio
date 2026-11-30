// The seamless pattern's tile on raw RGB pictures made here, and its calls (one, or two without a motif photo) on a fake provider: no network, database or bucket.
import { randomBytes } from 'node:crypto';
import { FEATURE_PROMPTS, type ImageModelConfig } from '@cvs/core/models';
import type { ImageProvider, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import { ProviderHttpError } from '@cvs/core/providers/http';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { createSeamless, cut, decode, description, MOTIF, type OutcomeStore, quilt, SEAMLESS_JOB, seamlessTile, tileSide } from './seamless';

const N = 64;
const M = N - N / 8; // the quilted tile's side
const noise = (n = N) => randomBytes(n * n * 3);
const px = (raw: Buffer, x: number, y: number, n = N) => [...raw.subarray((y * n + x) * 3, (y * n + x) * 3 + 3)];
const pixels = (n = N) => Array.from({ length: n * n }, (_, i) => [i % n, Math.floor(i / n)] as const);
/** An N x N picture whose pixel (x, y) is f(x, y). */
const picture = (f: (x: number, y: number) => number[]) => {
  const a = Buffer.alloc(N * N * 3);
  for (const [x, y] of pixels()) a.set(f(x, y), (y * N + x) * 3);
  return a;
};

describe('cut', () => {
  test('follows the lane where the two overlapping pictures agree, a row at most from one column to the next', () => {
    const [o, w] = [8, 44];
    const lane = Array.from({ length: w }, (_, x) => [2, 2, 3, 4, 5, 6, 6, 5, 4, 3, 2][Math.floor(x / 4)]!);
    const e = new Float64Array(o * w).fill(100);
    lane.forEach((i, x) => (e[i * w + x] = 0));
    expect([...cut(e, o, w)]).toEqual(lane);
  });

  test('ends within a row of where it starts, as the tile wraps round there, even when the cheapest way across does not', () => {
    const [o, w] = [8, 30];
    const e = new Float64Array(o * w).fill(100);
    for (let x = 0; x < w; x++) e[(1 + Math.floor(x / 5)) * w + x] = 0; // a stair from row 1 down to row 6
    const c = [...cut(e, o, w)];
    expect(Math.abs(c[0]! - c.at(-1)!)).toBeLessThanOrEqual(1);
    expect(c.filter((i, x) => i < 1 || i >= o || (x > 0 && Math.abs(i - c[x - 1]!) > 1))).toEqual([]);
  });
});

describe('quilt', () => {
  test('gives back the repeat of a picture that already repeats every n - n/8 pixels both ways, pixel for pixel', () => {
    const t = noise(M);
    expect(quilt(picture((x, y) => px(t, x % M, y % M, M)), N).equals(t)).toBe(true);
  });

  test("only moves the picture's own pixels: each tile pixel (x, y) comes from (x or x + n - n/8, y or y + n - n/8)", () => {
    const tile = quilt(picture((x, y) => [x * 4, y * 4, 0]), N);
    expect(tile.length).toBe(M * M * 3);
    const moved = pixels(M).filter(([x, y]) => {
      const [r, g] = px(tile, x, y, M) as [number, number];
      return ![x, x + M].includes(r / 4) || ![y, y + M].includes(g / 4);
    });
    expect(moved).toEqual([]);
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
  test('is n x n and wraps as smoothly as it runs inside: the last column meets the first, and the last row the first, as neighbours do', async () => {
    // Smooth waves that repeat every n - n/8 pixels, so the quilt is their repeat and what is tested is the scaling back to n.
    const wave = (v: number) => Math.round(100 * Math.sin((2 * Math.PI * v) / M));
    const tile = await seamlessTile(picture((x, y) => [128 + wave(x), 128 + wave(y + M / 4), 128]), N);
    expect(tile.length).toBe(N * N * 3);
    const step = (p: number[], q: number[]) => Math.max(...p.map((v, i) => Math.abs(v - q[i]!)));
    const most = (pairs: [number[], number[]][]) => Math.max(...pairs.map(([p, q]) => step(p, q)));
    const inside = most(pixels().filter(([x, y]) => x < N - 1 && y < N - 1).flatMap(([x, y]) => [[px(tile, x, y), px(tile, x + 1, y)], [px(tile, x, y), px(tile, x, y + 1)]] as [number[], number[]][]));
    const wrap = most(Array.from({ length: N }, (_, k) => [[px(tile, N - 1, k), px(tile, 0, k)], [px(tile, k, N - 1), px(tile, k, 0)]] as [number[], number[]][]).flat());
    expect(inside).toBeGreaterThan(5); // the waves do change from pixel to pixel
    expect(wrap).toBeLessThanOrEqual(inside + 1);
  });
});

describe('createSeamless', () => {
  const model: ImageModelConfig = { id: 'nb', provider: 'vertex', endpoint: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', ratios: ['auto', '1:1'], maxImages: 3, imagePrices: { '1K': '0.034' }, features: ['seamless_pattern'] };
  const req: ImageSubmitRequest = { model, prompt: 'the pattern', imageUrls: ['asset://motif'], ratio: '1:1', resolution: '1K', thinking: 'minimal' };
  const drawn = async () => `data:image/png;base64,${(await sharp(noise(), { raw: { width: N, height: N, channels: 3 } }).png().toBuffer()).toString('base64')}`;
  const ok = async (): Promise<ProviderStatus> => ({ state: 'succeeded', outputUrl: await drawn(), costUsd: 0.034, costSource: 'estimate' });
  const refused: ProviderStatus = { state: 'failed', error: 'vertex: HTTP 400 bad request', costUsd: 0, costSource: 'reported' };
  const blocked: ProviderStatus = { state: 'failed', error: 'vertex returned no image: a safety block', costUsd: 0.034, costSource: 'estimate' }; // a 200 without an image is billed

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

  /** Each case's job ends failed with the error, at exactly the cost of the calls billed, which settle books as it is. */
  async function failsAt(job: ImageSubmitRequest, cases: [string, (ProviderStatus | Error)[], RegExp, number][]) {
    for (const [what, answers, error, cost] of cases) {
      const s = quick();
      const { providerJobId } = await s.submit(fake(answers).provider, job);
      const st = await statusOf(s, providerJobId);
      expect(st, what).toMatchObject({ state: 'failed', error: expect.stringMatching(error), exactCost: true });
      expect((st as { costUsd: number }).costUsd, what).toBeCloseTo(cost, 10);
    }
  }

  test('throws a refusal of the first call (a 4xx, a 429) unchanged and keeps nothing: nothing was billed, so the worker releases or queues the job again', async () => {
    for (const status of [400, 429]) {
      const e = new ProviderHttpError(status, '{}', `vertex: HTTP ${status} {}`);
      const { provider, sent } = fake([e]);
      const store = memory();
      await expect(createSeamless(store).submit(provider, req)).rejects.toBe(e);
      expect([sent.length, store.keys.size]).toEqual([1, 0]);
    }
  });

  test('never throws a failure once the call took: it ends failed at the exact cost billed', async () => {
    await failsAt(req, [
      ['the call answered a refusal (unbilled)', [refused], /after 1 of 1 calls: vertex: HTTP 400/, 0],
      ['the call was blocked for safety (billed)', [blocked], /after 1 of 1 calls: vertex returned no image/, 0.034],
      ['the call was queued, not answered (counted at its estimate)', [{ state: 'queued' }], /after 1 of 1 calls: Nano Banana 2.1 queued the call/, 0.034],
    ]);
  });

  test("sends the job's prompt and motif at 1:1 and keeps one square PNG, the quilted tile, at the one call's cost", async () => {
    const { provider, sent, released } = fake([await ok()]);
    const store = memory();
    const s = createSeamless(store);
    const { providerJobId } = await s.submit(provider, req);
    expect(providerJobId.startsWith(SEAMLESS_JOB)).toBe(true);
    expect(sent.map((r) => [r.prompt, r.ratio, r.resolution, r.thinking, r.imageUrls])).toEqual([['the pattern', '1:1', '1K', 'minimal', ['asset://motif']]]);
    expect(released).toEqual(['call-1']);
    const st = (await statusOf(s, providerJobId)) as Extract<ProviderStatus, { state: 'succeeded' }>;
    expect([st.state, st.costSource]).toEqual(['succeeded', 'estimate']);
    expect(st.costUsd).toBeCloseTo(0.034, 10);
    expect(await sharp(Buffer.from(st.outputUrl.replace(/^data:image\/png;base64,/, ''), 'base64')).metadata()).toMatchObject({ format: 'png', width: N, height: N });
    // Another worker finds it in the store after a restart; once released it is gone, and a status then reports it lost at the three calls the Run is priced at.
    const next = createSeamless(store);
    expect(await statusOf(next, providerJobId)).toEqual(st);
    await next.release({ providerJobId, model, resolution: '1K' });
    expect(store.keys.size).toBe(0);
    const lost = await statusOf(createSeamless(store), providerJobId);
    expect(lost).toMatchObject({ state: 'failed', error: 'the seamless pattern was lost when the worker restarted', costSource: 'estimate', exactCost: true });
    expect((lost as { costUsd: number }).costUsd).toBeCloseTo(0.102, 10);
  });

  describe('without a motif photo', () => {
    const written = `${FEATURE_PROMPTS.seamless_pattern}. hoa cúc vàng nhỏ trên nền xanh navy`;
    const bare: ImageSubmitRequest = { ...req, prompt: written, imageUrls: [] };
    const motifCall = `${MOTIF}. hoa cúc vàng nhỏ trên nền xanh navy`;

    test('asks for five to eight different, separate motifs in English, with the description after it', () => {
      expect(MOTIF).toMatch(/^[ -~]+$/);
      expect(MOTIF).not.toMatch(/\.$/);
      for (const kept of ['five to eight different motifs', 'vary in pose, size and angle', 'each whole and separate', 'scattered loosely', 'plain background', 'no pattern, no repetition', 'no text, no border, no frame']) expect(MOTIF).toContain(kept);
      expect(description(written)).toBe('hoa cúc vàng nhỏ trên nền xanh navy');
      expect(description('the pattern')).toBe('the pattern'); // a prompt without the instruction is taken whole
    });

    test('draws the motif first, then the pattern from it inline, and keeps the tile at the two calls summed', async () => {
      const { provider, sent, released } = fake([await ok(), await ok()]);
      const s = createSeamless(memory());
      const { providerJobId } = await s.submit(provider, bare);
      expect(sent.map((r) => [r.prompt, r.ratio, r.resolution, r.thinking])).toEqual([
        [motifCall, '1:1', '1K', 'minimal'],
        [written, '1:1', '1K', 'minimal'],
      ]);
      expect(sent.map((r) => r.imageUrls)).toEqual([[], [expect.stringMatching(/^data:image\/(png|jpeg);base64,/)]]);
      expect(released).toEqual(['call-1', 'call-2']);
      const st = (await statusOf(s, providerJobId)) as Extract<ProviderStatus, { state: 'succeeded' }>;
      expect(st.state).toBe('succeeded');
      expect(st.costUsd).toBeCloseTo(0.068, 10);
    });

    test('throws a refusal of the motif call unchanged, and fails a refusal of the pattern call at the exact cost of the calls billed', async () => {
      for (const status of [400, 429]) {
        const e = new ProviderHttpError(status, '{}', `vertex: HTTP ${status} {}`);
        const { provider, sent } = fake([e]);
        const store = memory();
        await expect(createSeamless(store).submit(provider, bare)).rejects.toBe(e);
        expect([sent.length, store.keys.size]).toEqual([1, 0]);
      }
      await failsAt(bare, [
        ['the pattern call answered a refusal', [await ok(), refused], /after 2 of 2 calls: vertex: HTTP 400/, 0.034],
        ['the pattern call stayed refused with 429 through every retry', [await ok(), tooMany(), tooMany(), tooMany(), tooMany()], /after 1 of 2 calls: vertex: HTTP 429/, 0.034],
        ['the pattern call was queued, not answered (counted at its estimate)', [await ok(), { state: 'queued' }], /after 2 of 2 calls: Nano Banana 2.1 queued the call/, 0.068],
      ]);
    });

    test('sends the pattern call again after a 429, up to three times within the deadline, but never a 4xx', async () => {
      const retried = fake([await ok(), tooMany(), tooMany(), await ok()]);
      const s = quick();
      const { providerJobId } = await s.submit(retried.provider, bare);
      expect(retried.sent.map((r) => r.prompt)).toEqual([motifCall, written, written, written]);
      expect(await statusOf(s, providerJobId)).toMatchObject({ state: 'succeeded' });
      // Past the deadline no retry starts; a 400 is never sent again.
      for (const [answers, deadline] of [[[await ok(), tooMany(), await ok()], 0], [[await ok(), new ProviderHttpError(400, '{}', 'vertex: HTTP 400 {}'), await ok()], undefined]] as const) {
        const once = fake([...answers]);
        const t = quick(memory(), deadline);
        expect(await statusOf(t, (await t.submit(once.provider, bare)).providerJobId)).toMatchObject({ state: 'failed', exactCost: true });
        expect(once.sent).toHaveLength(2);
      }
    });
  });
});
