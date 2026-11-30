// The seamless pattern app (feature `seamless_pattern`): one call to an image model draws the pattern, and the worker makes it a square tile that repeats with no
// visible seam, for all-over print, by image quilting (Efros and Freeman, SIGGRAPH 2001). The picture's first rows overlap its last rows, and the cut through the
// overlap where the two differ least (mostly the plain background between motifs) decides which of them shows; then the same across the columns. The tile loses
// n/8 each way and is scaled back to n.
// Until 2026-11-29 two more calls asked the model to redraw the seam, rolled into the middle. It sent the picture back as it was (a local 1K probe: the cross changed
// by 3.6 levels against 3.1 elsewhere), so the tiles kept a straight cut a quarter of the way up; given the seam painted out grey, it filled the grey but left new
// cuts along its edges and through its middle.
// A job with no motif photo first draws one (MOTIF), so it makes two calls: from a description alone, call 1 drew one arrangement 2 x 2 in all six 1K Runs on prod
// (2026-11-29, PR #747 and #748), while from a photo it did not. A motif of one small group came back stamped in a grid in all three probes (PR #752), so MOTIF asks
// for five to eight different motifs. The Run is still priced at three calls (owner's choice).
// The calls run inside the job's submit (worker.ts), never in its delivery, which is retried and would pay for them again.
import { randomUUID } from 'node:crypto';
import { callsPerJob, FEATURE_PROMPTS } from '@cvs/core/models';
import type { CostSource, ImageProvider, ImageProviderJob, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import { imageEstimate, ProviderHttpError } from '@cvs/core/providers/http';
import sharp from 'sharp';
import { fitForInline } from './real-providers';

/** The motif call of a job with no motif photo; the member's description follows it after ". ". */
export const MOTIF =
  'A sheet of the subject described after this instruction, to be used as the motifs of a print: five to eight different motifs of it that vary in pose, size and angle, each whole and separate, ' +
  'scattered loosely on a plain background with empty space between them. ' +
  'Flat vector-like illustration, crisp edges, no pattern, no repetition, no text, no border, no frame';

/** The member's description in a job's prompt: what follows the fixed instruction (basePrompt, apps/web/src/lib/prompt-limit.ts), or the whole prompt when it does not start with it. */
export function description(prompt: string): string {
  const head = `${FEATURE_PROMPTS.seamless_pattern}. `;
  return prompt.startsWith(head) ? prompt.slice(head.length) : prompt;
}

/** A seamless pattern's provider job id starts with this; the worker, not the provider, keeps its outcome. */
export const SEAMLESS_JOB = 'seamless:';

// The calls before are paid once a later call is refused with 429 (Google bills no refused call), so a refusal is waited out this many times before the job fails. A retry starts only
// within RETRY_DEADLINE_MS of the submit's start, which leaves room in the worker's 1,400 s drain for the adapter's own 429 round (up to about 3 min) and an image call (6 to 8 s).
const RETRY_MS = [2_000, 5_000, 10_000];
const RETRY_DEADLINE_MS = 300_000;

/** The side of the working tile: the first picture's width as a multiple of 16, so the overlap (n/8) and the scale back (8/7) land on whole pixels. */
export const tileSide = (width: number): number => Math.max(16, Math.round(width / 16) * 16);

/**
 * The cheapest cut through an overlap o rows high and w columns wide, where `e` says how different the two overlapping pictures are at each pixel: for each column,
 * the row (1 to o - 1) from which the lower picture shows instead of the upper one, moving at most one row from a column to the next. The path also ends within a
 * row of where it starts, as the tile wraps round there.
 */
export function cut(e: Float64Array, o: number, w: number): Int32Array {
  const cost = new Float64Array(o * w);
  const from = new Int8Array(o * w);
  const run = (start: number | undefined, end: (i: number) => boolean): Int32Array => {
    for (let i = 1; i < o; i++) cost[i * w] = start === undefined || i === start ? e[i * w]! : Infinity;
    for (let x = 1; x < w; x++) {
      for (let i = 1; i < o; i++) {
        let best = cost[i * w + x - 1]!;
        let step = 0;
        if (i > 1 && cost[(i - 1) * w + x - 1]! < best) {
          best = cost[(i - 1) * w + x - 1]!;
          step = -1;
        }
        if (i < o - 1 && cost[(i + 1) * w + x - 1]! < best) {
          best = cost[(i + 1) * w + x - 1]!;
          step = 1;
        }
        cost[i * w + x] = best + e[i * w + x]!;
        from[i * w + x] = step;
      }
    }
    let last = 0;
    for (let i = 1; i < o; i++) if (end(i) && (last === 0 || cost[i * w + w - 1]! < cost[last * w + w - 1]!)) last = i;
    const path = new Int32Array(w);
    path[w - 1] = last;
    for (let x = w - 1; x > 0; x--) path[x - 1] = path[x]! + from[path[x]! * w + x]!;
    return path;
  };
  // The cheapest path from any row, then the cheapest one that starts where that one ended and comes back to it.
  const s = run(undefined, () => true)[w - 1]!;
  return run(s, (i) => Math.abs(i - s) <= 1);
}

/** `px` (w x h RGB) made to wrap from its last row to its first: its first o rows overlap its last o along the cheapest cut, so it comes out o rows shorter. */
function wrapRows(px: Buffer, w: number, h: number, o: number): Buffer {
  const at = (x: number, y: number) => (y * w + x) * 3;
  const e = new Float64Array(o * w);
  for (let i = 0; i < o; i++) {
    for (let x = 0; x < w; x++) {
      const [b, t] = [at(x, h - o + i), at(x, i)];
      e[i * w + x] = (px[b]! - px[t]!) ** 2 + (px[b + 1]! - px[t + 1]!) ** 2 + (px[b + 2]! - px[t + 2]!) ** 2;
    }
  }
  const c = cut(e, o, w);
  const out = Buffer.alloc(w * (h - o) * 3);
  for (let y = 0; y < h - o; y++) {
    for (let x = 0; x < w; x++) {
      const p = at(x, y < c[x]! ? h - o + y : y); // above the cut, the last rows; below it, the first
      px.copy(out, (y * w + x) * 3, p, p + 3);
    }
  }
  return out;
}

/** `px` (w x h RGB) turned about its diagonal: h wide and w high, its columns as rows. */
function transpose(px: Buffer, w: number, h: number): Buffer {
  const out = Buffer.alloc(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.copy(out, (x * h + y) * 3, (y * w + x) * 3, (y * w + x) * 3 + 3);
  return out;
}

/** Call 1's picture `a` (n x n RGB) made to wrap both ways: a tile n - n/8 square. */
export function quilt(a: Buffer, n: number): Buffer {
  const [o, m] = [n / 8, n - n / 8];
  const rows = wrapRows(a, n, n, o); // n wide, m high
  return transpose(wrapRows(transpose(rows, n, m), m, n, o), m, m);
}

/** The tile from call 1's picture `a` (n x n RGB), quilted and scaled back to n x n over a margin taken from the opposite side, so the edges resample as the repeat goes on. */
export async function seamlessTile(a: Buffer, n: number): Promise<Buffer> {
  const m = n - n / 8;
  const q = 28; // scaled by n / m = 8/7, the margin becomes 32 whole pixels
  const s = m + 2 * q;
  const tile = quilt(a, n);
  const padded = Buffer.alloc(s * s * 3);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const p = ((((y - q) % m) + m) % m) * m + ((((x - q) % m) + m) % m);
      tile.copy(padded, (y * s + x) * 3, p * 3, p * 3 + 3);
    }
  }
  return sharp(padded, { raw: { width: s, height: s, channels: 3 } }).resize(n + 64, n + 64).extract({ left: 32, top: 32, width: n, height: n }).raw().toBuffer();
}

/** A picture's bytes as n x n RGB, stretched to the square (the model may answer a size off by a few pixels), any transparency on white. */
export async function decode(bytes: Buffer, n: number): Promise<Buffer> {
  return sharp(bytes).resize(n, n, { fit: 'fill' }).flatten({ background: '#ffffff' }).toColourspace('srgb').raw().toBuffer();
}

const png = (raw: Buffer, n: number) => sharp(raw, { raw: { width: n, height: n, channels: 3 } }).png().toBuffer();

/** Where outcomes outlive the process (the worker's object storage), as the Vertex adapter keeps its own. */
export interface OutcomeStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
}

/** The seamless pattern's submit and the status and release of its jobs, which read back the outcome submit kept. */
export function createSeamless(store: OutcomeStore, retryMs = RETRY_MS, deadlineMs = RETRY_DEADLINE_MS) {
  const outcomes = new Map<string, ProviderStatus>();
  const keyOf = (providerJobId: string) => `seamless-outcomes/${providerJobId.slice(SEAMLESS_JOB.length)}.json`;
  return {
    /**
     * Makes the call (two without a motif photo) on `provider` (the job's model, ratio 1:1, its resolution), quilts the tile and keeps a PNG outcome for status.
     * What the first call's submit throws (an input it cannot read, a 4xx, a 429) is thrown unchanged: nothing was billed, so the worker releases the estimate or queues
     * the job again. A 429 on the second call is sent again after each of `retryMs` (within `deadlineMs`). Any other failure after the first call ends in a failed outcome,
     * never a throw, whose cost is the exact sum of the calls the provider billed (`exactCost`), which settle books as it is rather than the three calls of the estimate.
     */
    async submit(provider: ImageProvider, req: ImageSubmitRequest): Promise<{ providerJobId: string }> {
      const started = Date.now();
      const calls = req.imageUrls.length > 0 ? 1 : 2;
      let made = 0; // calls the provider took
      let costUsd = 0;
      let costSource: CostSource = 'reported';
      const send = async (r: ImageSubmitRequest): Promise<{ providerJobId: string }> => {
        for (let n = 0; ; n++) {
          try {
            return await provider.submit(r);
          } catch (e) {
            const wait = retryMs[n];
            if (made === 0 || !(e instanceof ProviderHttpError && e.status === 429) || wait === undefined || Date.now() - started + wait > deadlineMs) throw e;
            await new Promise((resolve) => setTimeout(resolve, wait));
          }
        }
      };
      const call = async (prompt: string, imageUrls: string[]): Promise<Buffer> => {
        const job: ImageProviderJob = { ...(await send({ ...req, prompt, imageUrls, ratio: '1:1' })), model: req.model, resolution: req.resolution };
        made++;
        const s = await provider.status(job);
        await provider.release?.(job).catch(() => undefined); // a failure only leaves the provider's copy behind
        // shortcut: a provider that queues the call (fal) is not polled; the feature is on the Vertex rows only (migration 0130), whose calls answer at once. The queued call
        // may still be billed, so it counts at its estimate beside the calls before it; none follows it.
        if (!('costUsd' in s)) {
          costUsd += imageEstimate(job).costUsd;
          costSource = 'estimate';
          throw new Error(`${req.model.label} queued the call; the seamless pattern needs a model that answers at once`);
        }
        costUsd += s.costUsd;
        if (s.costSource === 'estimate') costSource = 'estimate';
        if (s.state !== 'succeeded') throw new Error(s.error);
        return Buffer.from(await (await fetch(s.outputUrl)).arrayBuffer());
      };
      // The drawn motif, inlined as the adapters inline an asset (fitForInline may make it a JPEG).
      const inline = async (raw: Buffer, n: number) => {
        const { bytes, contentType } = await fitForInline(await png(raw, n), 'image/png');
        return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;
      };
      let outcome: ProviderStatus;
      const side = async (bytes: Buffer) => tileSide((await sharp(bytes).metadata()).width ?? 0);
      try {
        let motif = req.imageUrls;
        if (motif.length === 0) {
          const drawn = await call(`${MOTIF}. ${description(req.prompt)}`, []);
          const m = await side(drawn);
          motif = [await inline(await decode(drawn, m), m)];
        }
        const first = await call(req.prompt, motif);
        const n = await side(first);
        const tile = await seamlessTile(await decode(first, n), n);
        outcome = { state: 'succeeded', outputUrl: `data:image/png;base64,${(await png(tile, n)).toString('base64')}`, costUsd, costSource };
      } catch (e) {
        if (made === 0) throw e;
        outcome = { state: 'failed', error: `the seamless pattern stopped after ${made} of ${calls} calls: ${e instanceof Error ? e.message : e}`.slice(0, 1000), costUsd, costSource, exactCost: true };
      }
      const providerJobId = `${SEAMLESS_JOB}${randomUUID()}`;
      outcomes.set(providerJobId, outcome);
      // A store that fails leaves the in-memory copy, as in the Vertex adapter.
      await store.put(keyOf(providerJobId), new TextEncoder().encode(JSON.stringify(outcome)), 'application/json').catch(() => undefined);
      return { providerJobId };
    },
    async status(job: ImageProviderJob): Promise<ProviderStatus> {
      const kept = outcomes.get(job.providerJobId) ?? (await store.get(keyOf(job.providerJobId)).then((b) => JSON.parse(new TextDecoder().decode(b)) as ProviderStatus, () => undefined));
      // The calls were made and billed; the job here does not say whether one or two, so the three the Run is priced at are booked.
      // shortcut: that books more than the calls made; book the one or two if such restarts show up in the ledger.
      return kept ?? { state: 'failed', error: 'the seamless pattern was lost when the worker restarted', costUsd: imageEstimate(job).costUsd * callsPerJob('seamless_pattern'), costSource: 'estimate', exactCost: true };
    },
    async cancel(): Promise<{ supported: boolean }> {
      return { supported: false }; // the calls ran at submit
    },
    // Not in status: a delivery that fails after a read must find the tile again on the next pass.
    async release(job: ImageProviderJob): Promise<void> {
      outcomes.delete(job.providerJobId);
      await store.delete(keyOf(job.providerJobId));
    },
  };
}
