// Duplicate models (migration 0075, owner decision 2026-11-06): the dearer row of a pair carries `twin_of`, the id of the cheaper row. Admin Settings does not list it,
// and the pickers offer it only in place of its twin while that twin cannot serve. The worker needs nothing: a job names one row.
import type { Queryable } from '@cvs/core/ledger';
import { callsPerJob, estimateUsd, extraInputUsd, imagePricesFor, usdPerSecondFor } from '@cvs/core/models';
import { videoInputs } from '@cvs/core/providers/fal';
import { modelStats, rank, scoreOf } from '@/lib/model-scores';

interface Twinned {
  id: string;
  provider: string;
  twin_of: string | null;
}

/** Whether a Vertex account can take jobs: the worker's credits guard keeps `settings.vertex_active_project` and sets it to null when every account has ended. */
async function vertexUsable(q: Queryable): Promise<boolean> {
  return (await q.query('select vertex_active_project is not null as on from settings where id = 1')).rows[0]?.on === true;
}

/** Whether the active Vertex account runs on credits only (`stop_when_credits_end` with a credit total): a job there costs no money while the guard keeps it active. */
export async function vertexOnCredits(q: Queryable): Promise<boolean> {
  return (
    (await q.query(
      `select exists (select 1 from settings s join vertex_accounts a on a.project_id = s.vertex_active_project where s.id = 1 and a.stop_when_credits_end and a.credit_total is not null) as on`,
    )).rows[0]?.on === true
  );
}

/** The last day of the active Vertex account's credits (`credit_expires_on`, YYYY-MM-DD), or null when none is recorded. */
export async function vertexCreditsLastDay(q: Queryable): Promise<string | null> {
  return (
    (await q.query(
      `select to_char(a.credit_expires_on, 'YYYY-MM-DD') as day from settings s join vertex_accounts a on a.project_id = s.vertex_active_project where s.id = 1`,
    )).rows[0]?.day ?? null
  );
}

/**
 * One row of each pair, from the enabled rows of a listing: the cheaper row, or the dearer one in its place when the cheaper cannot serve, which is when
 * `locked(row)` says so (fal's balance lock; the caller knows the estimate) or it is a Vertex row while no Vertex account is usable. A disabled twin is absent from
 * `rows`, so the other row stays. The dearer row is never put in place of one that works, nor when it could not serve itself (Vertex with no account).
 */
export async function onePerPair<T extends Twinned>(q: Queryable, rows: T[], locked: (row: T) => boolean = () => false): Promise<T[]> {
  if (!rows.some((r) => r.twin_of !== null)) return rows;
  const vertexOn = await vertexUsable(q);
  const usable = (r: T) => r.provider !== 'vertex' || vertexOn;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const drop = new Set<string>();
  for (const dear of rows) {
    const cheap = dear.twin_of === null ? undefined : byId.get(dear.twin_of);
    if (cheap) drop.add(usable(cheap) && !locked(cheap) ? dear.id : usable(dear) ? cheap.id : dear.id);
  }
  return rows.filter((r) => !drop.has(r.id));
}

/** Whether a new job may name model `id` now: the same choice as the pickers make (onePerPair over the row and its twins). */
export async function offeredNow(q: Queryable, id: string, locked: (row: Twinned & { kind: string; usd_per_second: string | null }) => boolean): Promise<boolean> {
  const { rows } = await q.query(
    `select id, provider, twin_of, kind, usd_per_second from model_configs
      where enabled and (id = $1 or twin_of = $1 or id = (select twin_of from model_configs where id = $1))`,
    [id],
  );
  return (await onePerPair(q, rows, locked)).some((r) => r.id === id);
}

/** What a video request needs of the row that runs it. */
export interface VideoNeed {
  durationSec: number;
  ratio: string;
  images: number;
  video: boolean;
  audioClips: number;
  endFrame: boolean;
  /** Native audio on (params.audio): a row with no audio price (BytePlus is priced for the silent clip) cannot make it. */
  audio: boolean;
}

interface VideoRow {
  endpoint: string;
  ratios: string[];
  durations_sec: number[];
  max_images: number;
  usd_per_second: string | null;
}

/** Whether `row` can make the request (its limits and what its endpoint takes). */
export function canServe(row: VideoRow, need: VideoNeed): boolean {
  const takes = videoInputs(row.endpoint, need.video);
  return (
    row.durations_sec.includes(need.durationSec) &&
    row.ratios.includes(need.ratio) &&
    need.images <= row.max_images &&
    (!need.video || takes.videoRefs !== null) &&
    (need.audioClips === 0 || (takes.audioClips !== null && need.audioClips <= takes.audioClips.max)) &&
    (!need.endFrame || takes.endFrame) &&
    (!need.audio || (row.usd_per_second !== null && usdPerSecondFor({ endpoint: row.endpoint, usdPerSecond: row.usd_per_second }, 'on') !== undefined))
  );
}

/**
 * The row a new video job runs on, so a pair of duplicates acts as one model (migration 0078): the named row, or, for a request it cannot make (a longer clip, a
 * reference video or audio clips, an end frame, sound), the first of its enabled twins offering the feature that can. Named rows without twins come back as they are.
 * The twins taking the most images come first: a reference row keeps the photos references, as the BytePlus rows send them, where an image-to-video row would crop
 * the first into the opening frame.
 */
export async function servingRow(q: Queryable, id: string, feature: string, need: VideoNeed): Promise<string> {
  const { rows } = await q.query(
    `select id, endpoint, ratios, durations_sec, max_images, usd_per_second from model_configs
      where id = $1 or (twin_of = $1 and enabled and $2 = any(features)) order by id = $1 desc, max_images desc, id`,
    [id, feature],
  );
  const [named, ...twins] = rows as (VideoRow & { id: string })[];
  if (named?.id !== id || canServe(named, need)) return id;
  return twins.find((t) => canServe(t, need))?.id ?? id;
}

/** What a job already made needs of a row that runs it again (a twin run, api/jobs `onTwin`). */
export const jobNeed = (job: { aspect: string; duration_s: number; input_asset_ids: string[]; params: Record<string, string> }): VideoNeed => ({
  durationSec: job.duration_s,
  ratio: job.aspect,
  images: job.input_asset_ids.length,
  video: job.params.videoAssetId !== undefined,
  audioClips: job.params.audioAssetIds?.split(',').length ?? 0,
  endFrame: job.params.endAssetId !== undefined,
  audio: job.params.audio === 'on',
});

export interface RetryTwin {
  id: string;
  label: string;
  provider: string;
  endpoint: string;
  usd_per_second: string | null;
  image_prices: Record<string, string> | null;
  thinking_levels: string[];
  thinking_prices: Record<string, Record<string, string>> | null;
}

type RetryJob = { model: string; feature: string; aspect: string; duration_s: number; input_asset_ids: string[]; params: Record<string, string> };

/**
 * The model a job BytePlus refused runs on again (api/jobs `onTwin`, and the price its button shows). An image job, or one refused for its sound, takes the first
 * enabled twin offering the job's feature that can make the job, the most images first as in servingRow. A video job refused for a real person (owner 2026-12-09)
 * takes the best-scoring enabled video model off BytePlus that offers the feature and can make the job, as a picker ranks (score, then price): BytePlus refuses
 * real people on every row, and the fal twin is often the dearest choice. Undefined when none can.
 */
export async function retryTwin(q: Queryable, job: RetryJob, reason?: string): Promise<RetryTwin | undefined> {
  const columns = 'id, label, provider, twin_of, kind, endpoint, ratios, durations_sec, max_images, usd_per_second, image_prices, thinking_levels, thinking_prices';
  const video = !(await q.query('select 1 from model_configs where id = $1 and kind = $2', [job.model, 'image'])).rowCount;
  if (reason === 'real_person' && video) {
    const { rows } = await q.query(`select ${columns} from model_configs where enabled and kind = 'video' and provider <> 'byteplus' and $1 = any(features) order by id`, [job.feature]);
    const able = (await onePerPair(q, rows)).filter((r) => canServe(r, jobNeed(job)));
    const stats = await modelStats(null);
    const scored = able.map((r) => ({ id: r.id as string, score: scoreOf(stats.get(r.id) ?? { passes: 0, total: 0, ok: 0, bad: 0 }).score, usd: Number(twinEstimate(r, { feature: job.feature, params: job.params, duration_s: job.duration_s, inputs: job.input_asset_ids.length }) ?? Infinity) }));
    const best = rank(scored).best;
    return able.find((r) => r.id === best);
  }
  const { rows } = await q.query(`select ${columns} from model_configs where twin_of = $1 and enabled and $2 = any(features) order by max_images desc, id`, [job.model, job.feature]);
  return rows.find((t) => t.kind === 'image' || canServe(t, jobNeed(job)));
}

/** The price of re-running a failed job on a twin, as the new job's estimate is made (api/jobs); null when the twin does not price the job's settings. */
export function twinEstimate(
  twin: { endpoint: string; usd_per_second: string | null; image_prices: Record<string, string> | null; thinking_levels: string[]; thinking_prices: Record<string, Record<string, string>> | null },
  job: { feature: string; params: Record<string, string>; duration_s: number; inputs: number },
): string | null {
  if (job.params.resolution !== undefined) {
    const prices = imagePricesFor({ ...twin, image_prices: twin.image_prices ?? {} }, job.params.thinking);
    return Object.hasOwn(prices, job.params.resolution) ? ((Number(prices[job.params.resolution]) + extraInputUsd(twin.endpoint, job.inputs)) * callsPerJob(job.feature)).toFixed(4) : null;
  }
  const perSecond = twin.usd_per_second === null ? undefined : usdPerSecondFor({ endpoint: twin.endpoint, usdPerSecond: twin.usd_per_second }, job.params.audio);
  return perSecond === undefined ? null : estimateUsd(perSecond, job.duration_s);
}
