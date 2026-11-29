// The seamless pattern app (feature `seamless_pattern`): three calls to one image model make a square tile that repeats with no visible seam, for all-over print.
// Call 1 draws the pattern A. Rolled by half the side, A's borders meet in a cross through the middle (R1); call 2 redraws it, and only the cross is taken from that
// picture, faded out near the borders (C1). The fade leaves two short pieces of seam by the middle of the edges; rolled by a quarter of the side (R2) they sit inside,
// where call 3 redraws them (C2). Every pixel near C2's borders is then a pixel of a rolled image, so the tile wraps as smoothly as any inside line: the 2026-11-28
// Vertex probe (Nano Banana 2.1, 1K) measured a mean difference of 6.6 across the wrap against 6.67 between neighbouring inside columns.
// A job with no motif photo first draws one (MOTIF), so it makes four calls: from a description alone, call 1 drew one arrangement 2 x 2 in all six 1K Runs on prod
// (2026-11-29, PR #747 and #748), while from a photo it did not. A motif of one small group came back stamped in a grid in all three probes (PR #752), so MOTIF asks
// for five to eight different motifs. The Run is still priced at three calls (owner's choice); the ledger books the calls made.
// The calls run inside the job's submit (worker.ts), never in its delivery, which is retried and would pay for them again.
import { randomUUID } from 'node:crypto';
import { callsPerJob, FEATURE_PROMPTS } from '@cvs/core/models';
import type { CostSource, ImageProvider, ImageProviderJob, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import { imageEstimate, ProviderHttpError } from '@cvs/core/providers/http';
import sharp from 'sharp';
import { fitForInline } from './real-providers';

export const FIX1 =
  'This square image is a repeating pattern tile. A hard seam runs through its middle: one vertical line and one horizontal line crossing at the centre, where motifs are cut off and do not line up. ' +
  'Redraw only the area along those two centre lines so every motif there is whole and the pattern flows continuously across them, matching the style, colours, motif size and spacing of the rest. ' +
  'Keep everything away from the centre lines exactly as it is. Same framing, no border, no text.';
export const FIX2 =
  'This square image is a repeating pattern tile with two short seams where motifs are cut off and do not line up: a short horizontal cut in the lower-left quarter and a short vertical cut in the upper-right quarter. ' +
  'Redraw only those two small areas so the motifs are whole and the pattern flows, matching the style, colours, motif size and spacing of the rest. Keep everything else exactly as it is. Same framing, no border, no text.';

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

/** The side of the working tile: the first picture's width as a multiple of 16, so the half, quarter and sixteenth rolls land on whole pixels. */
export const tileSide = (width: number): number => Math.max(16, Math.round(width / 16) * 16);

/** The n x n RGB picture moved right by dx and down by dy (either may be negative), wrapping round: what leaves one edge comes back at the opposite one. */
export function roll(raw: Buffer, n: number, dx: number, dy: number): Buffer {
  const out = Buffer.alloc(raw.length);
  const sx = ((dx % n) + n) % n;
  const sy = ((dy % n) + n) % n;
  for (let y = 0; y < n; y++) {
    const from = y * n * 3;
    const to = ((y + sy) % n) * n * 3;
    raw.copy(out, to + sx * 3, from, from + (n - sx) * 3);
    raw.copy(out, to, from + (n - sx) * 3, from + n * 3);
  }
  return out;
}

/** 1 up to `inner`, 0 from `outer`, a smoothstep between. */
export function ramp(d: number, inner: number, outer: number): number {
  if (d <= inner) return 1;
  if (d >= outer) return 0;
  const t = (d - inner) / (outer - inner);
  return 1 - t * t * (3 - 2 * t);
}

/** `top` laid over `base` (both n x n RGB) with the weight w(x, y); where it is 0 the pixel is `base`'s, byte for byte. */
export function mix(base: Buffer, top: Buffer, n: number, w: (x: number, y: number) => number): Buffer {
  const out = Buffer.from(base);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = w(x, y);
      if (a <= 0) continue;
      for (let c = 0; c < 3; c++) {
        const i = (y * n + x) * 3 + c;
        out[i] = Math.round(a * top[i]! + (1 - a) * base[i]!);
      }
    }
  }
  return out;
}

// The probe's proportions: a repair band of half-width n/8, feathered over n/16, and n/16 at every border left exactly as it was.
const sizes = (n: number) => ({ hw: n / 8, f: n / 16, m: n / 16 });
/** f(v) for v = 0 .. n - 1, worked out once, so a pixel's weight is two lookups (mix runs it on every pixel: 4 million at 2K). */
const table = (n: number, f: (v: number) => number) => Float64Array.from({ length: n }, (_, v) => f(v));

/** Where call 2's picture is taken: the centre cross, faded to 0 within the margin of every border, so the borders stay R1's. */
export function crossWeight(n: number): (x: number, y: number) => number {
  const { hw, f, m } = sizes(n);
  const arm = table(n, (v) => ramp(Math.abs(v - n / 2), hw, hw + f));
  const edge = table(n, (v) => 1 - ramp(Math.min(v, n - 1 - v), m, m + f));
  return (x, y) => Math.max(arm[x]! * edge[y]!, arm[y]! * edge[x]!);
}

/** Where call 3's picture is taken: around the two seam pieces the cross's fade left, which the quarter roll moved to (n/4, 3n/4) and (3n/4, n/4). */
export function boxWeight(n: number): (x: number, y: number) => number {
  const { hw, f, m } = sizes(n);
  const quarter = table(n, (v) => ramp(Math.abs(v - n / 4), m + f, m + 2 * f)); // the cut's length, along it
  const band = table(n, (v) => ramp(Math.abs(v - (3 * n) / 4), hw, hw + f)); // the repair band, across it
  return (x, y) => Math.max(Math.min(quarter[x]!, band[y]!), Math.min(band[x]!, quarter[y]!));
}

/** The tile from call 1's picture `a` (n x n RGB): `redraw` sends a rolled picture to the model with an instruction and answers its picture at n x n. */
export async function seamlessTile(a: Buffer, n: number, redraw: (prompt: string, raw: Buffer) => Promise<Buffer>): Promise<Buffer> {
  const r1 = roll(a, n, n / 2, n / 2);
  const c1 = mix(r1, await redraw(FIX1, r1), n, crossWeight(n));
  const r2 = roll(c1, n, n / 4, n / 4);
  return mix(r2, await redraw(FIX2, r2), n, boxWeight(n));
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
     * Makes the three calls (four without a motif photo) on `provider` (the job's model, ratio 1:1, its resolution), composes the tile and keeps a PNG outcome for status.
     * What the first call's submit throws (an input it cannot read, a 4xx, a 429) is thrown unchanged: nothing was billed, so the worker releases the estimate or queues
     * the job again. A 429 on a later call is sent again after each of `retryMs` (within `deadlineMs`). Any other failure after the first call ends in a failed outcome,
     * never a throw, whose cost is the exact sum of the calls the provider billed (`exactCost`), which settle books as it is rather than the three calls of the estimate.
     */
    async submit(provider: ImageProvider, req: ImageSubmitRequest): Promise<{ providerJobId: string }> {
      const started = Date.now();
      const calls = req.imageUrls.length > 0 ? 3 : 4;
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
      // Inlined as the adapters inline an asset (fitForInline may make it a JPEG: that is only the model's copy, the composite keeps the exact pixels).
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
        const tile = await seamlessTile(await decode(first, n), n, async (prompt, raw) => decode(await call(prompt, [await inline(raw, n)]), n));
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
      // The calls were made and billed: the three of a job with a motif photo are booked.
      // shortcut: a job without a motif photo made four, but the job here does not say which it was; book them too if such restarts show up in the ledger.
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
