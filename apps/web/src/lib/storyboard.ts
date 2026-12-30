// The storyboard video app's server side (api/storyboards; the pure parts and the worker's steps are @cvs/core/storyboard and apps/worker/src/storyboard.ts):
// the clip and image models a board offers, the board as the page reads it, and the Vietnamese refusals the routes share.
import type { Queryable } from '@cvs/core/ledger';
import { dailyClips } from '@cvs/core/limits';
import { ALWAYS_AUDIO, AUDIO_USD_PER_SECOND, estimateUsd, extraInputUsd, imagePricesFor, usdPerSecondFor, videoRunUsd } from '@cvs/core/models';
import { refusesRealPeople } from '@cvs/core/providers/byteplus';
import { startsOnImage, videoInputs } from '@cvs/core/providers/fal';
import { clipReady, defaultVideoModel, type EffectiveClip, effectiveClips, nearestDuration, STORYBOARD_MAX_REDOS, STORYBOARD_SEAMLESS_SCENE_SEC, type StoryboardScene } from '@cvs/core/storyboard';
import { MAX_BATCH } from '@/lib/apps';
import { providerRefusal } from '@/lib/job-failure';
import { onePerPair } from '@/lib/model-twins';
import { type falBalance, falCreditUsd, overCredit } from '@/lib/provider-credit';

/** A falBalance() read, taken by a route before any lock (provider-credit.ts) and handed on. */
export type FalBalance = Awaited<ReturnType<typeof falBalance>>;
import { qcView } from '@/lib/qc';

export const STORYBOARD_ASPECTS = ['9:16', '1:1', '16:9'] as const;
/** The image model a scene still is made on when it is enabled and offers the board's shape, at this resolution. */
export const STORYBOARD_IMAGE_MODEL = 'seedream-5.5';
const STORYBOARD_IMAGE_RESOLUTION = '1K';

export const NOT_FOUND = 'Không tìm thấy kịch bản này.';
export const STALE = 'Kịch bản vừa được thay đổi ở nơi khác. Hãy tải lại trang.';
export const IMAGES_FULL = 'Đã hết lượt tạo ảnh cho kịch bản này.';
export const MODEL_OFF = 'Mô hình đang tắt.';

export const notFound = () => Response.json({ error: NOT_FOUND }, { status: 404 });
export const refuse = (error: string, status = 409, extra: object = {}) => Response.json({ error, ...extra }, { status });

/** Every column of a board a route reads. */
export const BOARD_COLUMNS = `id, image_batch, user_id, store_id, product_asset_id, product_name, idea, aspect, model_id, duration_s, status, writing_scene, scenes, rev,
  output_asset_id, seamless_job_id, error, created_at, rendered_at, finished_at`;

export interface BoardRow {
  id: string;
  image_batch: string;
  user_id: string;
  store_id: string | null;
  product_asset_id: string | null;
  product_name: string | null;
  idea: string;
  aspect: string;
  model_id: string;
  duration_s: number;
  status: 'writing' | 'draft' | 'rendering' | 'joining' | 'succeeded' | 'failed';
  writing_scene: string | null;
  scenes: StoryboardScene[];
  rev: number;
  output_asset_id: string | null;
  seamless_job_id: string | null;
  error: string | null;
  created_at: Date;
  rendered_at: Date | null;
  finished_at: Date | null;
}

/** The caller's own live board of the active workspace (`lock`: for update, in a transaction), or undefined. */
export async function ownBoard(q: Queryable, id: string, userId: string, workspaceId: string, lock = false): Promise<BoardRow | undefined> {
  const { rows } = await q.query(`select ${BOARD_COLUMNS} from storyboards where id = $1 and user_id = $2 and workspace_id = $3 and deleted_at is null${lock ? ' for update' : ''}`, [id, userId, workspaceId]);
  return rows[0] as BoardRow | undefined;
}

/** The audio switch a clip is sent with: on for an endpoint that has one (sound kept when the model makes it, owner decision 2026-11-30); none where sound is always on or never. */
export const clipAudio = (endpoint: string): 'on' | undefined => (Object.hasOwn(AUDIO_USD_PER_SECOND, endpoint) && !ALWAYS_AUDIO.has(endpoint) ? 'on' : undefined);
const makesSound = (endpoint: string) => ALWAYS_AUDIO.has(endpoint) || Object.hasOwn(AUDIO_USD_PER_SECOND, endpoint);

/** A clip model a board may run, as the picker shows it: one clip's length (its duration nearest 5 s) and price, with sound priced in. */
export interface ClipModel {
  id: string;
  label: string;
  provider: string;
  endpoint: string;
  isMock: boolean;
  resolution: string | null;
  durationSec: number;
  estimateUsd: string;
  audio: boolean;
  /** It refuses a still with a real person in it (GET /api/models `noPeople`). */
  noPeople: boolean;
}

/**
 * Whether a board's clips on `model` end on the next scene's still, so the scenes flow into each other: the model takes an end frame (videoInputs) with one image
 * at the clip's length, as the jobs API checks it, and starts the clip on that image (startsOnImage: not a reference model), so each clip also starts where the one
 * before it ends (spike 2026-12-02 on Seedance 1.5 Pro). The worker then joins such a clip to the next with a cut.
 */
export function endsOnNextStill(model: Pick<ClipModel, 'endpoint' | 'durationSec'>): boolean {
  const takes = videoInputs(model.endpoint);
  return (
    takes.endFrame && startsOnImage(model.endpoint) && (takes.endMaxSec === null || model.durationSec <= takes.endMaxSec) && (takes.endMaxImages === null || takes.endMaxImages >= 1)
  );
}

/**
 * The clip models for `aspect`: the enabled video rows offering it that take an image, one of each pair of duplicates (onePerPair), without a fal row its balance cannot
 * pay for now, cheapest first, and the default (core defaultVideoModel, the cheapest with sound) among them. `fal` is a falBalance() read taken before any lock, as it may call fal.
 */
export async function clipModels(q: Queryable, aspect: string, fal: FalBalance): Promise<{ models: ClipModel[]; defaultId: string | null }> {
  const credit = await falCreditUsd(q, fal);
  const { rows } = await q.query(
    `select id, label, provider, endpoint, twin_of, kind, ratios, durations_sec, max_images, usd_per_second::text, output_resolution
       from model_configs where enabled and kind = 'video' and 'video' = any(features) and $1 = any(ratios) and max_images >= 1 order by id`,
    [aspect],
  );
  const priced = rows.flatMap((r) => {
    const durationSec = nearestDuration(r.durations_sec as number[]);
    const perSecond = usdPerSecondFor({ endpoint: r.endpoint, usdPerSecond: r.usd_per_second }, clipAudio(r.endpoint));
    return durationSec === undefined || perSecond === undefined || r.usd_per_second === null ? [] : [{ ...r, durationSec, estimateUsd: videoRunUsd(r.endpoint, perSecond, durationSec, endsOnNextStill({ endpoint: r.endpoint, durationSec }) ? [null, null] : [null], 0) }];
  });
  const locked = (r: { provider: string; estimateUsd: string }) => overCredit(r.provider, r.estimateUsd, credit);
  const offered = (await onePerPair(q, priced, locked)).filter((r) => !locked(r));
  const fallback = defaultVideoModel(
    offered.map((r) => ({ id: r.id, provider: r.provider, endpoint: r.endpoint, ratios: r.ratios, durationsSec: r.durations_sec, maxImages: r.max_images, usdPerSecond: r.usd_per_second })),
    aspect as (typeof STORYBOARD_ASPECTS)[number],
  );
  const models = offered
    .map((r) => ({ id: r.id, label: r.label, provider: r.provider, endpoint: r.endpoint, isMock: r.provider === 'mock', resolution: r.output_resolution, durationSec: r.durationSec, estimateUsd: r.estimateUsd, noPeople: refusesRealPeople(r.provider, r.endpoint), audio: makesSound(r.endpoint) }))
    .sort((a, b) => Number(a.estimateUsd) - Number(b.estimateUsd) || a.id.localeCompare(b.id));
  return { models, defaultId: fallback?.id ?? null };
}

/**
 * The seamless video's model, the enabled video row listing 'storyboard' that offers `aspect` (Kling 4.0, migration 0136), and its price for `n` scenes of
 * STORYBOARD_SEAMLESS_SCENE_SEC (sound is its row's price: ALWAYS_AUDIO); undefined when it is off or a fal balance read now cannot pay for it.
 */
export async function seamlessModel(q: Queryable, aspect: string, n: number, fal: FalBalance): Promise<{ id: string; provider: string; estimateUsd: string } | undefined> {
  const credit = await falCreditUsd(q, fal);
  const r = (await q.query(`select id, provider, usd_per_second::text from model_configs where enabled and kind = 'video' and 'storyboard' = any(features) and $1 = any(ratios) order by id limit 1`, [aspect])).rows[0];
  const usd = r && estimateUsd(r.usd_per_second, STORYBOARD_SEAMLESS_SCENE_SEC * n);
  return r && !overCredit(r.provider, usd, credit) ? { id: r.id, provider: r.provider, estimateUsd: usd } : undefined;
}

/** Every scene's still job, and the first reason the scenes cannot be animated (a still not made yet, or deleted or purged) as a 409 refusal, or null. */
export async function sceneStills(q: Queryable, scenes: StoryboardScene[]): Promise<{ images: Map<string, { status: string; output_asset_id: string | null; gone: boolean }>; refusal: Response | null }> {
  const images = new Map(
    (
      await q.query(`select id, status, output_asset_id, (deleted_at is not null or purged_at is not null) as gone from jobs where id = any($1::text[])`, [scenes.map((s) => s.imageJobId).filter(Boolean)])
    ).rows.map((r) => [r.id as string, r as { status: string; output_asset_id: string | null; gone: boolean }]),
  );
  for (const [i, s] of scenes.entries()) {
    const image = s.imageJobId ? images.get(s.imageJobId) : undefined;
    if (!image || image.status !== 'succeeded') return { images, refusal: refuse(`Cảnh ${i + 1} chưa có ảnh. Hãy tạo ảnh cho mọi cảnh trước.`) };
    if (image.gone || !image.output_asset_id) return { images, refusal: refuse(`Ảnh cảnh ${i + 1} đã bị xoá, hãy tạo lại ảnh`) };
  }
  return { images, refusal: null };
}

/**
 * The model a scene still is made on: STORYBOARD_IMAGE_MODEL at 1K while it is offered and offers `aspect`, else the cheapest offered Image Generation model that takes an
 * image and offers it, at its cheapest resolution. Offered is what a Run may name now: one row of each pair of duplicates (onePerPair: a Vertex row with no usable
 * account gives way to its fal twin), without a fal row its balance cannot pay for. The price is one job's, with the product photo as its one input; `maxImages` says
 * whether it also takes scene 1's still (images route), and `anchoredUsd` is a job's price with that second image; `isMock` a mock row's (it books 0 USD). Undefined when none offers the shape.
 */
export async function sceneImageModel(q: Queryable, aspect: string, fal: FalBalance): Promise<{ id: string; resolution: string; estimateUsd: string; maxImages: number; anchoredUsd: string; isMock: boolean } | undefined> {
  const credit = await falCreditUsd(q, fal);
  const { rows } = await q.query(
    `select id, provider, twin_of, endpoint, max_images, image_prices, thinking_levels, thinking_prices from model_configs
      where enabled and kind = 'image' and 'image' = any(features) and max_images >= 1 and $1 = any(ratios) order by id`,
    [aspect],
  );
  type Option = { id: string; resolution: string; estimateUsd: string; maxImages: number; anchoredUsd: string; isMock: boolean };
  const priced: { id: string; provider: string; twin_of: string | null; options: Option[] }[] = rows.map((r) => ({
    ...r,
    options: Object.entries(imagePricesFor(r)).map(([resolution, price]) => ({
      id: r.id as string,
      resolution,
      estimateUsd: (Number(price) + extraInputUsd(r.endpoint, 1)).toFixed(4),
      maxImages: r.max_images as number,
      anchoredUsd: (Number(price) + extraInputUsd(r.endpoint, Math.min(2, r.max_images))).toFixed(4),
      isMock: r.provider === 'mock',
    })),
  }));
  // A row is locked when fal cannot pay even its cheapest resolution, with scene 1's still as a second input (the dearer job a board sends), so every scene can run on it.
  const locked = (r: (typeof priced)[number]) => r.options.length === 0 || r.options.every((o) => overCredit(r.provider, o.anchoredUsd, credit));
  const options = (await onePerPair(q, priced, locked)).filter((r) => !locked(r)).flatMap((r) => r.options.filter((o) => !overCredit(r.provider, o.anchoredUsd, credit)));
  return options.find((o) => o.id === STORYBOARD_IMAGE_MODEL && o.resolution === STORYBOARD_IMAGE_RESOLUTION) ?? options.sort((a, b) => Number(a.estimateUsd) - Number(b.estimateUsd))[0];
}

/** How many image jobs the board's image batch holds (deleted ones too: they were sent all the same), against MAX_BATCH. */
export const imagesSent = async (q: Queryable, board: Pick<BoardRow, 'image_batch' | 'user_id'>): Promise<number> =>
  (await q.query(`select count(*)::int as n from jobs where user_id = $1 and params->>'batch' = $2`, [board.user_id, board.image_batch])).rows[0].n;

const FAILED = ['failed', 'failed_unknown', 'timed_out'];
export const isFailed = (status: string | undefined) => FAILED.includes(status ?? '');

/** A scene's job as the page shows it, with what JobFailureNote reads of a failed one. */
interface JobView {
  id: string;
  modelId: string;
  status: string;
  error: string | null;
  failureReason: string | null;
  resolution: string | null;
  unbilled: boolean;
  outputAssetId: string | null;
  gone: boolean;
  qc: ReturnType<typeof qcView>;
}

/**
 * What the board has cost so far, from the ledger (each job's rows net, so a running job counts its estimate and a settled one its cost): per scene key, its stills
 * and clips (current and replaced, with their retries), and the board's total: every job of its image and clip batches (a deleted scene's too) plus its writer calls.
 */
export async function boardCosts(q: Queryable, b: Pick<BoardRow, 'id' | 'image_batch' | 'user_id' | 'scenes'>): Promise<{ scenes: Map<string, string>; totalUsd: string }> {
  const owned = b.scenes.map((s) => ({ key: s.key, ids: [s.imageJobId, s.clipJobId, ...(s.pastJobIds ?? [])].filter(Boolean) }));
  const { rows } = await q.query(
    `with recursive own(key, id) as (
       select e->>'key', x from jsonb_array_elements($3::jsonb) e cross join jsonb_array_elements_text(e->'ids') x
       union
       select o.key, j.id from own o join jobs j on j.retry_of = o.id and j.params->>'batch' = any($2::text[])
     ),
     spent as (select job_id, sum(usd) as usd from cost_entries where job_id in (select id from jobs where user_id = $1 and params->>'batch' = any($2::text[])) group by job_id)
     select o.key, coalesce(sum(s.usd), 0)::numeric(12, 4)::text as usd from own o left join spent s on s.job_id = o.id group by o.key
     union all
     select null, ((select coalesce(sum(usd), 0) from spent) + (select coalesce(sum(usd), 0) from cost_entries where kind = 'llm' and ref like $4))::numeric(12, 4)::text`,
    [b.user_id, [b.id, b.image_batch], JSON.stringify(owned), `llm:storyboard:${b.id}:%`],
  );
  return { scenes: new Map(rows.filter((r) => r.key !== null).map((r) => [r.key as string, r.usd as string])), totalUsd: rows.find((r) => r.key === null).usd };
}

/**
 * The board as the page reads it: its scenes with each one's image job and effective clip (the newest of its retry chain), the redos left, the clip models and the
 * chosen one's price, the image price and how many image jobs the board may still make, and the caller's clips today against the daily cap. `display` is the status
 * with `partial` for a render with a scene whose clip failed or was refused.
 */
export async function boardView(q: Queryable, b: BoardRow, fal: FalBalance) {
  const { clips } = await effectiveClips(q, b.id);
  const ids = [...b.scenes.map((s) => s.imageJobId), ...clips.map((c) => c?.jobId), b.seamless_job_id].filter((x): x is string => !!x);
  const { rows } = await q.query(
    `select j.id, j.model, (select m.output_resolution from model_configs m where m.id = j.model) as output_resolution, j.status, j.error, j.feature, j.qc, j.params, j.output_asset_id, (j.deleted_at is not null or j.purged_at is not null) as gone,
            coalesce((select bool_or(c.is_final) and sum(c.usd) = 0 from cost_entries c where c.job_id = j.id), false) as unbilled
       from jobs j where j.id = any($1::text[])`,
    [ids],
  );
  const jobs = new Map<string, JobView>(
    rows.map((r) => [
      r.id,
      { id: r.id, modelId: r.model, status: r.status, error: r.error, failureReason: providerRefusal(r.error)?.reason ?? null, resolution: r.params.resolution ?? null, modelResolution: r.output_resolution, unbilled: r.unbilled, outputAssetId: r.output_asset_id, gone: r.gone, qc: qcView(r) },
    ]),
  );
  // One after another: `q` may be a transaction's client, which runs one query at a time.
  const { models, defaultId } = await clipModels(q, b.aspect, fal);
  const image = await sceneImageModel(q, b.aspect, fal);
  const sent = await imagesSent(q, b);
  const today = await dailyClips(q, b.user_id);
  const owner = await q.query(`select system from users where id = $1`, [b.user_id]);
  const costs = await boardCosts(q, b);
  const seamless = await seamlessModel(q, b.aspect, b.scenes.length, fal);
  const model = models.find((m) => m.id === b.model_id) ?? null;
  // A clip's model as the page may name it: the offered row of its pair when its own row is not (onePerPair).
  const pairs = (await q.query('select id, twin_of from model_configs where twin_of is not null')).rows as { id: string; twin_of: string }[];
  const offered = (id: string) =>
    [id, ...pairs.flatMap((p) => (p.id === id ? [p.twin_of] : p.twin_of === id ? [p.id] : []))].find((x) => models.some((m) => m.id === x)) ?? id;
  const clipJob = (id: string | undefined) => {
    const job = id && jobs.get(id);
    return job ? { ...job, modelId: offered(job.modelId) } : null;
  };
  const scenes = b.scenes.map((s, i) => ({
    key: s.key,
    vi: s.vi,
    image: s.image,
    motion: s.motion,
    stale: !!s.stale,
    redosLeft: Math.max(0, STORYBOARD_MAX_REDOS - s.redos),
    submitting: submittingNow(s),
    waiting: !!s.waiting,
    imageJob: (s.imageJobId && jobs.get(s.imageJobId)) || null,
    clipJob: clipJob(clips[i]?.jobId),
    spentUsd: costs.scenes.get(s.key) ?? '0.0000',
  }));
  const partial = b.status === 'rendering' && !b.seamless_job_id && scenes.some((s) => !s.submitting && (!s.clipJob || isFailed(s.clipJob.status) || s.clipJob.gone));
  return {
    id: b.id,
    idea: b.idea,
    aspect: b.aspect,
    productAssetId: b.product_asset_id,
    productName: b.product_name,
    status: b.status,
    display: partial ? 'partial' : b.status,
    writingScene: b.writing_scene,
    rendered: b.rendered_at !== null,
    rev: b.rev,
    error: b.error,
    scenes,
    modelId: b.model_id,
    models,
    defaultModelId: defaultId,
    clipUsd: model?.estimateUsd ?? null,
    totalUsd: model ? (Number(model.estimateUsd) * scenes.length).toFixed(4) : null,
    seamlessUsd: seamless?.estimateUsd ?? null,
    /** The seamless video's job while it runs, once it made the board's video, or after it failed (the board back in draft). */
    seamlessJob: (b.seamless_job_id && jobs.get(b.seamless_job_id)) || null,
    imageUsd: image?.estimateUsd ?? null,
    imageAnchoredUsd: image?.anchoredUsd ?? null,
    spentUsd: costs.totalUsd,
    cast: b.scenes[0]?.cast ?? '',
    imagesLeft: Math.max(0, MAX_BATCH - sent),
    clipsToday: { used: today.today, cap: today.cap },
    joinBlocker: b.status === 'failed' && b.rendered_at ? joinBlocker(clips) : null,
    outputAssetId: b.output_asset_id,
    /** The board's maker is a system account, whose results the Library lists only with `system=1`. */
    ownerSystem: owner.rows[0]?.system === true,
    createdAt: b.created_at,
  };
}

/** Scene writes (a whole board or one scene) the user made today in Vietnam: the booked ones (a write that cost nothing is not counted) and the ones still writing. */
export async function writesToday(q: Queryable, userId: string): Promise<number> {
  const { rows } = await q.query(
    `select (select count(*) from cost_entries where user_id = $1 and kind = 'llm' and ref like 'llm:storyboard:%' and usd > 0
               and (created_at at time zone 'Asia/Ho_Chi_Minh')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date)::int
          + (select count(*) from storyboards where user_id = $1 and status = 'writing' and deleted_at is null)::int as n`,
    [userId],
  );
  return rows[0].n;
}

/** The text for a write refused over the daily limit. */
export const writesFull = (limit: number) => `Bạn đã viết ${limit} kịch bản hôm nay, mức tối đa một ngày. Hãy quay lại vào ngày mai.`;

/** The text for a render the daily clip cap cannot take whole (the cap counts each clip). */
export const clipsShort = (n: number, used: number, cap: number) => `Không đủ lượt clip hôm nay cho ${n} cảnh: đã dùng ${used}/${cap} lượt hôm nay.`;

/** Why a board's clips cannot be joined now, in Vietnamese, or null: every scene's effective clip succeeded and is still there. */
export function joinBlocker(clips: (EffectiveClip | undefined)[]): string | null {
  const i = clips.findIndex((c) => !clipReady(c));
  if (i < 0) return null;
  return clips[i]?.gone ? `Clip cảnh ${i + 1} đã bị xoá: thử lại cảnh này` : `Clip cảnh ${i + 1} chưa xong.`;
}

/** How long a scene's `submitting` mark holds: longer than a route takes to make its jobs, so a mark a stopped server left lapses. */
export const SUBMIT_MS = 5 * 60_000;
/** A scene a route is still making a job for (its mark is fresh). */
export const submittingNow = (s: Pick<StoryboardScene, 'submitting'>, now = Date.now()): boolean => !!s.submitting && now - Date.parse(s.submitting) < SUBMIT_MS;

/**
 * Changes one scene of a board in place, found by its key, without touching the others or the rev: `set` is merged into it and the keys in `drop` are removed. Used to
 * store a job id as soon as the job is made, so a request that stops later never leaves a job without its scene. `where` adds a guard on the board's row.
 */
export async function patchScene(q: Queryable, id: string, key: string, set: object, drop: string[] = [], where = 'true'): Promise<boolean> {
  const { rowCount } = await q.query(
    `update storyboards set scenes = (select coalesce(jsonb_agg(case when e->>'key' = $2 then (e - $4::text[]) || $3::jsonb else e end order by o), '[]'::jsonb)
                                        from jsonb_array_elements(scenes) with ordinality t(e, o))
      where id = $1 and ${where}`,
    [id, key, JSON.stringify(set), drop],
  );
  return rowCount === 1;
}

/** Removes the `submitting` mark of the scenes `keys` (all of them when omitted). */
export const clearSubmitting = (q: Queryable, id: string, keys?: string[]) =>
  q.query(
    `update storyboards set scenes = (select coalesce(jsonb_agg(case when $2::text[] is null or e->>'key' = any($2::text[]) then e - 'submitting' else e end order by o), '[]'::jsonb)
                                        from jsonb_array_elements(scenes) with ordinality t(e, o))
      where id = $1`,
    [id, keys ?? null],
  );
