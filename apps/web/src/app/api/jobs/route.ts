import { reserve, withTransaction } from '@cvs/core/ledger';
import { checkCaps, dailyClips } from '@cvs/core/limits';
import { callsPerJob, estimateUsd, extraInputUsd, FEATURE_PROMPTS, imagePricesFor, MOTION_IMAGE_MAX_SEC, PRODUCT_VIEWS, PROMPT_CEILING, promptLimit, SEAMLESS_RESOLUTIONS, textToImage, usdPerSecondFor, videoRunUsd } from '@cvs/core/models';
import { videoInputs, videoRefProblem } from '@cvs/core/providers/fal';
import { VIDEO_QUEUE, videoSendOptions } from '@cvs/core/queue';
import { ASPECTS, COMPANY_WORKSPACE_ID, ERP_PERSONAL_WORKSPACE, FEATURES } from '@cvs/db';
import { fillInputSlots, imageSizes } from '@cvs/db/assets';
import { agentCharge, agentPrecheck, chargedRequests } from '@/lib/agent-access';
import { pool } from '@/lib/auth';
import { CAP_MESSAGES } from '@/lib/caps';
import { STORE_TEAM_CODE, storeAllowed } from '@/lib/billing';
import { mp4VideoInfo, readJson } from '@/lib/assets';
import { boss } from '@/lib/queue';
import { findChoice } from '@/lib/choices';
import { providerRefusal, TWIN_REASONS } from '@/lib/job-failure';
import { qcView } from '@/lib/qc';
import { jobNeed, offeredNow, retryTwin, servingRow, twinEstimate } from '@/lib/model-twins';
import { ANGLE_GRIDS, BATCH_FEATURES, cleanName, DOG_BREEDS, EDIT_BACKGROUNDS, HOOK_RATIO, HOOK_SECONDS, hookEffect, isBatchId, isHexColor, itemPrompt, KEEP_MODEL, LISTING_SHOTS, MAX_BATCH, MAX_MODELS, MAX_NAME, MAX_PICTURES, MAX_POSE_TEXT, MAX_POSES, MOCKUP_PRODUCTS, nameOk, PET_STYLES, POSE_BACKGROUNDS, RECOLOR_COLORS } from '@/lib/apps';
import { BRAND_FEATURES, withBrand } from '@/lib/brand';
import { fashionModelPrompt, mentionsMinor, parseFashionTraits } from '@/lib/fashion-model';
import { basePrompt } from '@/lib/prompt-limit';
import { ADVANCED_MAX_SCRIPT, END_TEXT_POSITIONS, isParamFormat, MAX_END_TEXT, MAX_ENDING, MAX_HIGHLIGHT, MAX_HIGHLIGHTS, MAX_HOOK, PARAM_FORMATS, UNBOXING_ROLES } from '@/lib/marketing';
import { falBalance, falCreditUsd, overCredit } from '@/lib/provider-credit';
import { modelStats } from '@/lib/model-scores';
import { jobIds } from '@/lib/job-ids';
import { guard } from '@/lib/session';
import { getRange } from '@/lib/storage';
import { garmentCap, poseOf, POSES } from '@/lib/try-on-stock';

/** Create Video takes up to 9 images (the most a fal reference schema allows, as Fash offers); the model's max_images is checked under the lock. */
const MAX_IMAGES = 9;
/** Marketing Studio Advanced (`params.format` 'advanced') takes up to 7 reference images, as on the reference site; the model's max_images is checked under the lock. */
const MAX_ADVANCED_IMAGES = 7;
/** An image job may name more inputs; the model's own max_images is checked under the lock. */
const MAX_IMAGE_INPUTS = 16;
/** The features that run on a video model; every other feature runs on an image model. */
const VIDEO_FEATURES = ['video', 'marketing', 'motion_control', 'hook_effect', 'video_edit'];
/** The features that offer Enhance, as on Fash: Create Videos and Image Generation; and the video edit, whose own words it turns into one English edit instruction. */
const ENHANCE_FEATURES = ['video', 'image', 'video_edit'];
const QUALITIES = ['auto', 'low', 'medium', 'high'];
/** The shortest reference audio clip, as on Fash. */
const MIN_AUDIO_MS = 2000;
/** The apps that need more than one input image; the model's own max_images is the upper limit. Try On has its own message below. */
const MIN_INPUTS: Record<string, number> = { character_swap: 2, model_swap: 2, face_swap: 2, jewelry_try_on: 2, lingerie_try_on: 2 };
/** `presetId` is null for a free prompt, and `prompt` is null when a preset supplies it (or, in a retry, when the original's is copied). An image job has `durationSec` 0, and no preset but Image Generation's style. */
type Spec = {
  assetIds: string[]; modelId: string; presetId: string | null; prompt: string | null; ratio: string; durationSec: number; storeId: string | null;
  feature: string; params: Record<string, string>;
  /** Enhance: the worker has an LLM rewrite the member's own prompt first (Create video, Image Generation and the video edit's own words only). */
  enhance: boolean;
  /** Add the chosen store's brand kit to the prompt (Marketing Studio and Image Generation only, lib/brand.ts). */
  useBrand: boolean;
};
/** What the item of each app that writes its own prompt is called, in the refusal of another prompt. */
const ITEM: Record<string, string> = { breed_swap: 'breed', pet_portrait: 'style', mockup_pack: 'product', name_swap: 'name', pose_generator: 'pose', product_recolor: 'color', listing_set: 'shot', angle_grid: 'grid', hook_effect: 'effect', video_edit: 'quick edit' };
const bad = (error: string) => Response.json({ error }, { status: 400 });

/** The most of an MP4's `moov` box clipProblem reads: a clip's header is a few hundred KB, so a bigger one is left to fal. */
const MAX_MOOV_BYTES = 8 * 1024 * 1024;

/** An MP4's `moov` box, found by reading only the top-level box headers before it (a few ranged reads, wherever the encoder put it), so a 200 MB clip is never held whole. */
async function moovOf(s3Key: string, size: number): Promise<Uint8Array | undefined> {
  for (let at = 0, boxes = 0; at + 8 <= size && boxes < 32; boxes++) {
    const h = await getRange(s3Key, `bytes=${at}-${Math.min(at + 15, size - 1)}`);
    if (h.length < 8) return undefined;
    const v = new DataView(h.buffer, h.byteOffset, h.byteLength);
    const short = v.getUint32(0);
    const length = short === 1 && h.length >= 16 ? Number(v.getBigUint64(8)) : short === 0 ? size - at : short;
    if (length < 8) return undefined;
    if (String.fromCharCode(...h.subarray(4, 8)) === 'moov') return length > MAX_MOOV_BYTES ? undefined : getRange(s3Key, `bytes=${at}-${at + length - 1}`);
    at += length;
  }
  return undefined;
}

/** Why a clip of `size` bytes does not fit the picture size and frame rate the enabled model `modelId` takes (videoRefProblem), read from its file's header; null when it fits,
 * when the model takes no clip, or when the file or its header cannot be read (as for a frame rate the header does not give): fal then decides. */
async function clipProblem(modelId: string, s3Key: string, size: number): Promise<string | null> {
  const endpoint: string | undefined = (await pool.query('select endpoint from model_configs where id = $1 and enabled', [modelId])).rows[0]?.endpoint;
  if (!endpoint || !videoInputs(endpoint).videoRefs) return null;
  try {
    const moov = await moovOf(s3Key, size);
    const info = moov && mp4VideoInfo(moov);
    return info ? videoRefProblem(endpoint, info) : null;
  } catch {
    return null;
  }
}

/** The most store ids one `?stores` list may name. */
const STORE_LIST_MAX = 50;

/**
 * `?mine`: the "My jobs" tray. The caller's 20 latest jobs that are not deleted, newest first (`before=<job id>` pages on from that job, `status` and `feature` filter; the MCP jobs_list tool), whether the worker is offline
 * (no heartbeat for 60 s), `clips`: the video clips made today against the daily clip cap, and `queue`: how many jobs of the whole app are queued and how many submitting or running (counts only). `retried` is true once the job has its one manual retry.
 * `failureReason` is `real_person` or `sensitive_input` when the provider refused the job's input image, `output_audio` when it refused the sound it made, `upper_body_image`,
 * `upper_body_video` or `motion_short` when Motion Control could not read its inputs, `provider_down` when fal's model server failed (read from `error`), else null. `unbilled` is true once the ledger closed the job at $0.
 * `twin` is `{ modelId, label, provider, estimateUsd }` of the model a job refused for a real person or its sound can be retried on (POST `onTwin`; lib/model-twins.ts retryTwin:
 * the enabled twin, migration 0075, or for a video refused for a real person the best-scoring model off BytePlus), else null.
 * `estimateUsd`, what the job was booked at, is a spend figure: null outside the company workspace (docs/WORKSPACES.md §3). The twin's price is a
 * pre-run estimate, as on a Run button, and stays. `qc` is the product check of a succeeded image result (lib/qc.ts), else null. `storeId` is the job's store (null for none).
 *
 * `?stores=<id>,<id>` (1 to STORE_LIST_MAX store ids of this workspace) instead of `?mine`: the jobs of EVERY member of this workspace in those stores, with the same
 * fields, filters and paging (`before` is any listed job's id), each with its `creator` ({ id, name }). Only for a workspace owner or an Admin (403 otherwise): it is
 * how a team lead's tool (the VET ERP module) sees its sellers' jobs, running and failed ones too, which the Library does not list. `favorite` stays the caller's own.
 */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const q = new URL(request.url).searchParams;
  let ids: string[] | null;
  try {
    ids = jobIds(q);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return bad(error.message);
  }
  if (q.has('settle')) {
    // guard() admits only the configured bridge PAT to the ERP personal workspace.
    if (g.workspaceId !== ERP_PERSONAL_WORKSPACE) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (q.size !== 4 || q.get('personal') !== '1' || q.get('settle') !== '1' || q.get('mine') !== '1' || ids === null) {
      return bad('settlement requires personal=1, settle=1, mine=1 and explicit job IDs');
    }
    // Keep the ledger available after a clip is trashed or its media is purged.
    const { rows } = await pool.query<{ id: string; settledUsd: string }>(
      `select j.id, c.usd::text as "settledUsd"
         from jobs j join job_costs c on c.job_id = j.id and c.is_final
        where j.workspace_id = $1 and j.user_id = $2 and j.id = any($3::text[])`,
      [g.workspaceId, g.session.user.id, ids],
    );
    return Response.json({ jobs: rows }, {
      headers: { 'X-CVS-Job-Filter': '1', 'X-CVS-Job-Settlement': '1', 'Cache-Control': 'private, no-store' },
    });
  }
  const storesParam = q.get('stores');
  if (!q.has('mine') && storesParam === null) return bad('only ?mine or ?stores is supported');
  if (q.has('mine') && storesParam !== null) return bad('?mine and ?stores do not go together');
  const stores = storesParam === null ? null : [...new Set(storesParam.split(',').map((s) => s.trim()))];
  if (stores !== null && (stores.length === 0 || stores.length > STORE_LIST_MAX || stores.some((s) => !/^[A-Za-z0-9_-]{1,80}$/.test(s)))) return bad(`stores must be 1 to ${STORE_LIST_MAX} store ids`);
  if (stores !== null && g.workspaceRole !== 'owner' && g.session.user.role !== 'admin') return Response.json({ error: 'forbidden' }, { status: 403 });
  const since = q.get('since');
  // Postgres gets the time as JS read it, so a day JS rolls over (Feb 30) is not a 500.
  const sinceAt = since === null ? null : new Date(since);
  if (sinceAt !== null && (!/^\d{4}-\d{2}-\d{2}T/.test(since!) || Number.isNaN(sinceAt.getTime()) || sinceAt.getUTCFullYear() < 2000)) return bad('since must be an ISO date and time');
  const [jobs, worker, clips, queue] = await Promise.all([
    pool.query(
      `select j.id, j.status, j.error, j.is_mock, j.feature, j.aspect, j.duration_s, j.params, j.model, j.retry_of, j.output_asset_id, j.poster_asset_id, j.created_at, j.started_at, j.finished_at, j.provider_queue_position, j.face_match, j.qc,
              j.prompt, j.preset_id, j.input_asset_ids, exists (select 1 from jobs r where r.retry_of = j.id and r.retry_of is not null) as retried,
              exists (select 1 from favorites f where f.user_id = $1 and f.job_id = j.id) as favorite,
              (select c.usd::text from cost_entries c where c.job_id = j.id and c.kind = 'estimate') as estimate_usd,
              coalesce((select bool_or(c.is_final) and sum(c.usd) = 0 from cost_entries c where c.job_id = j.id), false) as unbilled,
              exists (select 1 from model_configs m where m.id = j.model and 'storyboard' = any(m.features)) as seamless,
              j.store_id, j.user_id, (select u.name from users u where u.id = j.user_id) as creator_name
         from jobs j where j.workspace_id = $2 and j.deleted_at is null
          and (case when $7::text[] is null then j.user_id = $1 else j.store_id = any($7::text[]) end)
          and ($8::text[] is null or j.id = any($8::text[]))
          and ($3::text is null or (j.created_at, j.id) < (select b.created_at, b.id from jobs b where b.id = $3 and b.workspace_id = $2 and (case when $7::text[] is null then b.user_id = $1 else b.store_id = any($7::text[]) end) and ($8::text[] is null or b.id = any($8::text[]))))
          and ($4::text is null or j.status = $4) and ($5::text is null or j.feature = $5)
          and ($6::timestamptz is null or greatest(j.created_at, j.started_at, j.finished_at) > $6)
        order by j.created_at desc, j.id desc limit 20`,
      [g.session.user.id, g.workspaceId, q.get('before'), q.get('status'), q.get('feature'), sinceAt?.toISOString() ?? null, stores, ids],
    ),
    pool.query(`select not exists (select 1 from worker_heartbeat where beat_at > now() - interval '60 seconds') as offline`),
    ids === null ? dailyClips(pool, g.session.user.id) : null,
    // The whole app's queue (counts only), so a member can tell how busy the worker is (InvokeAI's queue count badge).
    ids === null ? pool.query(`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status in ('submitting', 'running'))::int as running from jobs where status in ('queued', 'submitting', 'running') and deleted_at is null and (workspace_id = $1) = $2`, [ERP_PERSONAL_WORKSPACE, g.workspaceId === ERP_PERSONAL_WORKSPACE]) : null,
  ]);
  // Only a job that BytePlus refused for a real person and has not been retried has a twin to offer; its price is what the new job's estimate would be.
  const refused = jobs.rows.filter((r) => !r.retried && !r.retry_of && ['failed', 'failed_unknown', 'timed_out'].includes(r.status) && TWIN_REASONS.includes(providerRefusal(r.error)?.reason as string));
  const twins = new Map<string, { modelId: string; label: string; provider: string; estimateUsd: string | null }>();
  if (refused.length > 0) {
    // The model a retry would take (retryTwin), with that run's price; the scores and fal's credit are read once for them all.
    const ctx = { stats: await modelStats(null), credit: await falCreditUsd(pool, await falBalance()) };
    for (const j of refused) {
      const t = await retryTwin(pool, j, providerRefusal(j.error)?.reason, ctx);
      if (t) twins.set(j.id, { modelId: t.id, label: t.label, provider: t.provider, estimateUsd: twinEstimate(t, { feature: j.feature, params: j.params, duration_s: j.duration_s, images: await imageSizes(pool, j.input_asset_ids, g.workspaceId) }) });
    }
  }
  return Response.json({
    workerOffline: worker.rows[0].offline,
    clips,
    queue: queue?.rows[0] as { queued: number; running: number } | undefined,
    jobs: jobs.rows.map((r) => ({
      id: r.id, status: r.status, error: r.error, failureReason: providerRefusal(r.error)?.reason ?? null, isMock: r.is_mock, feature: r.feature, ratio: r.aspect, durationSec: r.duration_s, resolution: r.params.resolution ?? null, modelId: r.model, retryOf: r.retry_of,
      retried: r.retried, twin: twins.get(r.id) ?? null, outputAssetId: r.output_asset_id, posterAssetId: r.poster_asset_id, createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, providerQueue: r.provider_queue_position,
      // For the History card: the member's own words (a free prompt on Create video, Image Generation and a video edit, the pose generator's own pose; elsewhere the prompt is composed, so the kept brief),
      // the inputs, the format and the caller's favourite; `traits` is a Fashion Model Generator job's own traits (JSON), which its save dialog starts from.
      text: r.params.brief ?? r.params.poseText ?? ((r.feature === 'video' && !r.preset_id) || r.feature === 'image' || (r.feature === 'video_edit' && !r.params.color && !r.params.background && !r.params.swap) ? r.prompt : null), inputAssetIds: r.input_asset_ids,
      traits: r.feature === 'fashion_model' ? (r.params.traits ?? null) : null, garments: r.params.garments ? Number(r.params.garments) : null, format: r.params.format ?? null, roles: r.params.roles ?? null, view: r.params.view ?? null, breed: r.params.breed ?? null, style: r.params.style ?? null, product: r.params.product ?? null, name: r.params.name ?? null,
      // The pose generator's pose (Try On keeps its own pose too, which its card does not name) or its own words.
      pose: r.feature === 'pose_generator' ? (r.params.pose ?? null) : null, poseText: r.params.poseText ?? null, poseRef: r.params.poseRef ?? null, faceMatch: r.face_match, qc: qcView(r), color: r.params.color ?? null, shot: r.params.shot ?? null, grid: r.params.grid ?? null, effect: r.params.effect ?? null, background: r.feature === 'video_edit' ? (r.params.background ?? null) : null, batch: r.params.batch ?? null, favorite: r.favorite, estimateUsd: (g.workspaceId === COMPANY_WORKSPACE_ID || g.workspaceId === ERP_PERSONAL_WORKSPACE) ? r.estimate_usd : null, unbilled: r.unbilled, seamless: r.seamless,
      storeId: r.store_id ?? null, ...(stores === null ? {} : { creator: { id: r.user_id, name: r.creator_name } }),
    })),
  }, ids === null ? undefined : { headers: { 'X-CVS-Job-Filter': '1', 'Cache-Control': 'private, no-store' } });
}

/**
 * Create a video job: 1-9 input images the caller may use (none on a model with a text-to-video twin, videoInputs `textOnly`: then a free prompt, no preset or end frame) (their own, or the inputs of a succeeded Library clip for Reuse), an enabled
 * model, a preset or a free prompt (exactly one; a free prompt is trimmed, 1 character up to the model's prompt limit (promptLimit), and stored with a null preset), the ratio and duration the model allows, and an optional visible store. The caps are checked and the job and its
 * `estimate` ledger row are written in one transaction (429 when a cap refuses, or when a fal Run's estimate is over what fal can still spend, lib/provider-credit.ts; nothing sent); the pg-boss job is sent afterwards.
 * `feature` (default `video`) picks the kind of job. `video` and `marketing` take a video model and the durations above, an optional `params.audio` (below), and
 * an optional `params.endAssetId`, the end frame: one of the caller's own live images, on a model whose fal request builder takes one (videoInputs); `video` also takes an optional
 * `params.audioAssetIds`, reference audio: the caller's own MP3/WAV clips (comma-separated ids), each at least 2 s, within the model's count and total length, and with a free
 * prompt its sections kept for reuse (`params.hookText` up to 200 characters and `params.ending` up to 200, already in the prompt); and no other `params`. `marketing` needs exactly 2 inputs (the model photo, then the product photo) and a prompt, no preset;
 * with `params.format` 'advanced' (Marketing Studio Advanced) it takes 1 to 7 reference images instead, up to the model's `max_images`, and an optional `params.videoAssetId`, one of the caller's own
 * MP4/MOV clips as the reference video, on a model that takes one (videoInputs `videoRefs`) within its length, size and image limits; the estimate then includes the clip's billed seconds (usdPerSecondWithVideo). Marketing also keeps `params.hookText` (the member's
 * own hook) and `params.ending` (the last shot), both already in its prompt, up to 200 characters, and `params.endText` (one line, up to 60 characters) with its optional `params.endTextPos` (bottom, middle or top), which the worker burns
 * over the clip's last 2 s. A video job's optional `params.audio` 'on' prices
 * it at the endpoint's audio price (AUDIO_USD_PER_SECOND; refused on a model without one), and 'off' or none keeps it silent; an ALWAYS_AUDIO model has sound either way, at its stored price. Any other feature is an
 * image job: an enabled image model that lists the feature, no preset (Image Generation may name one of its enabled styles, whose prompt follows the member's, who keeps theirs as `params.brief`), a prompt (the apps in FEATURE_PROMPTS may omit it and get that one), 1 to the model's `max_images`
 * inputs (Try On, the two swaps and Face Swap need at least 2; Background Changer takes a prompt or a second image as the reference), one of the model's ratios (or `auto`), `params.resolution` (a key of the model's `image_prices`, which also sets the
 * estimate), an optional `params.quality` and an optional `params.thinking` (one of the model's `thinking_levels`; its `thinking_prices` set the estimate, the first level's when none is named). `durationSec` is not read and the job stores 0.
 * `motion_control` takes a video model that lists it, exactly 2 inputs (the character image, then an MP4/MOV reference video), ratio `auto`, no preset and
 * an optional prompt; its duration is the reference video's length rounded up (the body's `durationSec` is not read), which the model must allow.
 * `video_edit` takes a video model that lists it, 1 input (an MP4/MOV clip within the length, size, picture size and frame rate its endpoint takes: videoInputs, videoRefProblem), ratio `auto`,
 * no preset, and a quick edit, `params.color` (a swatch of RECOLOR_COLORS), `params.background` (a scene of EDIT_BACKGROUNDS) or `params.swap` `product` (a second input, the new product's
 * photo, on a model whose endpoint takes photos with the clip), with exactly the prompt it makes (videoEditPrompt), or else the member's own words, which Enhance may rewrite; its duration
 * is the clip's length rounded up (the body's `durationSec` is not read), which the model must allow.
 * `fashion_model` (the AI model generator) takes no input image, a text-to-image model that lists it, and `params.traits` (JSON, parseFashionTraits) with the prompt those traits make.
 * `multi_angle` (the multi-angle app) takes `params.view`, the id of one of PRODUCT_VIEWS: one job per view, the page sends one per view picked.
 * `breed_swap` (the breed swap app) takes `params.breed`, one of DOG_BREEDS, and exactly the prompt breedSwapPrompt makes of it: one job per breed, the page sends one per breed picked.
 * `pet_portrait` takes `params.style` (an id of PET_STYLES), `mockup_pack` `params.product` (an id of MOCKUP_PRODUCTS) with the design and an optional blank product photo, and `name_swap`
 * `params.name` (one name nameOk takes, already clean) and an optional `params.breed`; each takes exactly the prompt its item makes (itemPrompt), one job per item.
 * `pose_generator` takes one image (the person) and one of `params.pose` (a value of POSES) or `params.poseText` (the member's own words, clean as a name is, 1 to
 * MAX_POSE_TEXT characters), or two (the person, then a pose photo) and `params.poseRef` naming that second image; exactly one of the three, and an optional `params.background` (a value of
 * POSE_BACKGROUNDS), with exactly the prompt posePrompt (poseRefPrompt for a pose photo) makes of them: one job per pose and model photo (a catalogue Run is the same poses for up to MAX_MODELS photos).
 * `product_recolor` and `listing_set` take exactly one image (the product) and `params.color` (#RRGGBB in capitals, a swatch's or the member's own) or `params.shot` (an id of
 * LISTING_SHOTS; on KEEP_MODEL not a shot that redraws the product), with exactly the prompt its item makes: one job per colour or shot. `print_fix` takes exactly two images (the photo to fix, then the design) and its fixed instruction with the member's optional note after it.
 * `angle_grid` takes exactly one image (the product), `params.grid` (an id of ANGLE_GRIDS), that grid's ratio, 1K or 2K, and exactly the prompt gridPrompt makes of the grid; one job per Run, priced as one image.
 * `seamless_pattern` takes ratio 1:1, 1K or 2K (SEAMLESS_RESOLUTIONS), at most one image (the motif) and its fixed instruction with the member's optional description after it, at least one of the two;
 * its estimate is the price of two images (callsPerJob). `area_fix` takes two images (the photo, then its mask: white where it is redrawn) or three (then the right design or product, apps/worker/src/area-ref.ts) and a prompt, which goes to the model as written.
 * The batch apps (BATCH_FEATURES), Create image (a Run of 2 or 4 pictures), Create video (a Run of 2 to 4 camera angles) and Marketing Studio (a Run of several clips) also take `params.batch`, a UUID the page gives every job of one Run, by which History finds the whole Run again. As on the pages, a Run
 * (the caller's jobs of this workspace with that id) has at most MAX_BATCH jobs (a pose generator Run MAX_POSES per model photo, the job's first input, and MAX_MODELS photos; a product recolor or listing set Run MAX_PICTURES), and a mockup pack Run with a blank product photo one job (400 for one more).
 * Create video and Create image also take `params.app`, the id of the custom app of this workspace whose Run it is (api/custom-apps/[id]/run sets it, and the prompt must be the app's own).
 * Every other feature takes images only. `useBrand` (Marketing Studio and Image Generation) adds the chosen store's brand kit to the prompt (lib/brand.ts).
 * A store of another team than the caller's billing team is refused with 403 and `code` STORE_TEAM_CODE (lib/billing.ts); not naming a store stays allowed.
 * `retryOf` retries the caller's own failed job once: the inputs, model, preset, prompt, ratio, duration, team and store all come from the
 * original (the body may carry just `retryOf`; a store a member of a billing team may no longer pick, another team's, is dropped), the estimate from the model's current price. `onTwin: true` with `retryOf` runs it on the original model's enabled twin instead (migration 0075),
 * only for a job BytePlus refused for a real person in its photo or for the sound it made (`failureReason` real_person or output_audio), which the dearer fal twin may make (a video refused for a
 * real person runs on the best-scoring model off BytePlus instead, retryTwin). `twinModel`, the id the button showed, is refused with 409 when the retry would now take another model, and
 * `maxUsd` with `onTwin`, the price it showed, with 409 when the estimate is now above it (as a rerun).
 * `rerunOf` (with `maxUsd`, the price the member was shown, a number) runs the caller's own succeeded job again as a NEW job (404 for anyone else's): the same inputs, model, prompt, ratio, duration and params, and the store unless it is hidden now or the caller may no longer pick it (lib/billing.ts), through this same path, so the caps, the estimate at the model's current price, the ledger and the daily clip count apply as to any Run (no retry semantics: it can be rerun again, and the job has no `retry_of`).
 * It is refused with 409 when an input asset was deleted or purged, or (with the new `estimateUsd`, nothing reserved) when the estimate is above `maxUsd`, and as a Run is when its model is no longer enabled or its prompt is over the limit. A new Run may not name the dearer row of a pair of duplicate models while its twin can serve, nor the twin that cannot while the dearer one can (lib/model-twins.ts).
 */
export async function POST(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  // An agent's Run is a dry run (428 with the estimate) until it is resent with that confirm; a resent confirm replays its first answer. A paid storyboard
  // route's job (chargedRequests) has no confirm of its own: the route confirmed its total, and the job's share of it is a ceiling below.
  const agent = await agentPrecheck(g, request, body);
  if (agent instanceof Response) return agent;
  const { retryOf = null, onTwin = false, twinModel = null, rerunOf = null, maxUsd = null } = body ?? {};
  if (retryOf !== null && typeof retryOf !== 'string') return bad('retryOf must be a job id');
  if (rerunOf !== null && (typeof rerunOf !== 'string' || retryOf !== null)) return bad('rerunOf must be a job id, and does not go with retryOf');
  if ((rerunOf !== null || maxUsd !== null) && (typeof maxUsd !== 'number' || !Number.isFinite(maxUsd) || maxUsd < 0)) return bad('maxUsd must be the price the member was shown, in USD, with rerunOf or onTwin');
  if (maxUsd !== null && rerunOf === null && !onTwin) return bad('maxUsd goes only with rerunOf or onTwin');
  if (typeof onTwin !== 'boolean' || (onTwin && retryOf === null)) return bad('onTwin must be true or false, and only retries a job');
  if (twinModel !== null && (typeof twinModel !== 'string' || !onTwin)) return bad('twinModel must be the model id the retry button showed, with onTwin');
  const userId = g.session.user.id;

  // A retry or a rerun takes everything from the original job, so only a new Run is validated against the body.
  let spec: Spec | null = null;
  if (retryOf === null && rerunOf === null) {
    const { assetIds, modelId, presetId = null, prompt: rawPrompt = null, ratio, durationSec, storeId = null, feature = 'video', params: rawParams, enhance = false, useBrand = false } = body ?? {};
    const params = rawParams ?? {}; // null as well as absent: video clients may send it
    if (typeof feature !== 'string' || !(FEATURES as readonly string[]).includes(feature)) return bad(`feature must be one of ${FEATURES.join(', ')}`);
    const isImage = !VIDEO_FEATURES.includes(feature);
    const motion = feature === 'motion_control';
    const edit = feature === 'video_edit';
    // An app's empty prompt box means "no prompt", so its default applies (Motion Control has none: it sends no prompt).
    const freePrompt = (isImage || motion) && typeof rawPrompt === 'string' && rawPrompt.trim() === '' ? null : rawPrompt;
    const given = (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {}) as Record<string, string>;
    const advanced = feature === 'marketing' && given.format === 'advanced';
    const review = feature === 'marketing' && given.format === 'review';
    const unboxing = feature === 'marketing' && given.format === 'unboxing';
    const maxInputs = isImage ? MAX_IMAGE_INPUTS : advanced ? MAX_ADVANCED_IMAGES : MAX_IMAGES;
    // Image Generation, Create video, the Fashion Model Generator and the seamless pattern may have no image (text to image or video, on a model that offers it: checked with the model below).
    const fewest = feature === 'image' || feature === 'video' || feature === 'fashion_model' || feature === 'seamless_pattern' ? 0 : 1;
    if (!Array.isArray(assetIds) || assetIds.length < fewest || assetIds.length > maxInputs || !assetIds.every((a) => typeof a === 'string') || new Set(assetIds).size !== assetIds.length) {
      const repeated = Array.isArray(assetIds) ? assetIds.find((a, i) => assetIds.indexOf(a) !== i) : undefined;
      return bad(`assetIds must list ${fewest} to ${maxInputs} different asset ids${typeof repeated === 'string' ? `: ${repeated} is listed twice` : ''}`);
    }
    if (feature === 'fashion_model' && assetIds.length !== 0) return bad('the Fashion Model Generator takes no input images');
    if (feature === 'try_on' && assetIds.length < 2) return bad('Try On needs the person image and at least one garment image');
    if (feature === 'marketing' && !advanced && !unboxing && assetIds.length !== 2) return bad('Marketing Studio needs exactly 2 images: the model photo first, then the product photo');
    if (feature === 'marketing' && (presetId !== null || typeof freePrompt !== 'string' || freePrompt.trim() === '')) return bad('Marketing Studio takes a prompt and no preset');
    if (assetIds.length < (MIN_INPUTS[feature] ?? fewest)) return bad(`${feature} needs ${MIN_INPUTS[feature]} images`);
    if (motion && (assetIds.length !== 2 || presetId !== null)) return bad('Motion Control needs exactly 2 inputs (the character image, then the reference video) and no preset');
    if (typeof modelId !== 'string' || (presetId !== null && typeof presetId !== 'string') || (freePrompt !== null && typeof freePrompt !== 'string') || typeof ratio !== 'string' || (!isImage && !motion && !edit && !Number.isInteger(durationSec)) || (storeId !== null && typeof storeId !== 'string')) {
      return bad('modelId, ratio, durationSec (a whole number, video only), a presetId or a prompt, and an optional storeId are required');
    }
    const entries = params && typeof params === 'object' && !Array.isArray(params) ? Object.entries(params) : null;
    // Images take resolution, quality and thinking, plus the member's own text (and Try On its garment count) kept for reuse; Marketing Studio takes format ('advanced', 'unboxing' or 'review'),
    // audio ('on' or 'off'), an end frame, the end text the worker burns in (endText, endTextPos) and the form's own inputs. The kept inputs are never read by the
    // worker. Create video takes audio, an end frame, reference audio and its prompt's sections (hookText, ending); the others none.
    const keys = isImage ? ['resolution', 'quality', 'thinking', 'brief', ...(feature === 'try_on' ? ['garments', 'pose'] : feature === 'fashion_model' ? ['traits'] : feature === 'multi_angle' ? ['view'] : feature === 'breed_swap' ? ['breed'] : feature === 'pet_portrait' ? ['style'] : feature === 'mockup_pack' ? ['product'] : feature === 'name_swap' ? ['name', 'breed'] : feature === 'pose_generator' ? ['pose', 'poseText', 'poseRef', 'background'] : feature === 'product_recolor' ? ['color'] : feature === 'listing_set' ? ['shot'] : feature === 'angle_grid' ? ['grid'] : []), ...(BATCH_FEATURES.includes(feature) || feature === 'image' ? ['batch'] : []), ...(feature === 'image' ? ['app'] : [])] : feature === 'marketing' ? ['format', 'audio', 'endAssetId', 'videoAssetId', 'hook', 'hookText', 'location', 'brief', 'script', 'ending', 'endText', 'endTextPos', 'roles', 'highlights', 'batch'] : feature === 'video' ? ['audio', 'endAssetId', 'audioAssetIds', 'hookText', 'ending', 'batch', 'app'] : motion ? ['orientation'] : feature === 'hook_effect' ? ['effect', 'endAssetId'] : edit ? ['color', 'background', 'swap'] : [];
    if (!entries || entries.some(([k, v]) => !keys.includes(k) || typeof v !== 'string')) {
      return bad(keys.length > 0 ? `params may hold only ${keys.length > 1 ? `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}` : keys[0]}, as text` : 'params are for image features, Create video and Marketing Studio only');
    }
    if (isImage && given.resolution === undefined) return bad('params.resolution is required');
    if (feature === 'multi_angle' && !PRODUCT_VIEWS.some((v) => v.id === given.view)) return bad(`params.view must be one of ${PRODUCT_VIEWS.map((v) => v.id).join(', ')}`);
    if (feature === 'breed_swap' && !DOG_BREEDS.includes(given.breed ?? '')) return bad(`params.breed must be one of ${DOG_BREEDS.join(', ')}`);
    if (feature === 'pet_portrait' && !PET_STYLES.some((s) => s.id === given.style)) return bad(`params.style must be one of ${PET_STYLES.map((s) => s.id).join(', ')}`);
    if (feature === 'mockup_pack' && !MOCKUP_PRODUCTS.some((p) => p.id === given.product)) return bad(`params.product must be one of ${MOCKUP_PRODUCTS.map((p) => p.id).join(', ')}`);
    if (feature === 'mockup_pack' && assetIds.length > 2) return bad('the mockup pack takes the design and an optional blank product photo');
    // A name goes into the prompt as it is, so it is held to the rule the page checks the box with.
    if (feature === 'name_swap' && (given.name === undefined || given.name !== cleanName(given.name) || !nameOk(given.name))) return bad(`params.name must be one name of up to ${MAX_NAME} letters, digits, spaces, apostrophes or hyphens`);
    if (feature === 'name_swap' && given.breed !== undefined && !DOG_BREEDS.includes(given.breed)) return bad(`params.breed must be one of ${DOG_BREEDS.join(', ')}`);
    // One person in, one pose out: a pose of the list, the member's own words or a pose photo (the second image), never two of them in one job, so they cannot pull the prompt two ways.
    if (feature === 'pose_generator') {
      if (assetIds.length !== (given.poseRef === undefined ? 1 : 2)) return bad('the pose generator takes one image (the person), or two (the person, then the pose photo) with params.poseRef');
      if (given.poseRef !== undefined && given.poseRef !== assetIds[1]) return bad('params.poseRef must be the second image: the pose photo');
      if ([given.pose, given.poseText, given.poseRef].filter((v) => v !== undefined).length !== 1) return bad('the pose generator takes one of params.pose, params.poseText or params.poseRef, not two and not none');
      if (given.pose !== undefined && !poseOf(given.pose)) return bad(`params.pose must be one of ${POSES.map((p) => p.value).join(', ')}`);
      if (given.background !== undefined && !POSE_BACKGROUNDS.some((b) => b.value === given.background)) return bad(`params.background must be one of ${POSE_BACKGROUNDS.map((b) => b.value).join(', ')}`);
      // Own words go into the prompt as they are, so they are held to the page's cleaning (as a name is) and its length.
      if (given.poseText !== undefined && (given.poseText !== cleanName(given.poseText) || given.poseText === '' || given.poseText.length > MAX_POSE_TEXT || /\p{Cc}/u.test(given.poseText))) {
        return bad(`params.poseText must be the pose in your own words, trimmed, 1 to ${MAX_POSE_TEXT} characters`);
      }
    }
    // One product photo in, one colour or one listing shot out.
    if ((feature === 'product_recolor' || feature === 'listing_set') && assetIds.length !== 1) return bad(`the ${feature === 'product_recolor' ? 'product recolor' : 'listing set'} takes exactly one image: the product`);
    if (feature === 'product_recolor' && !isHexColor(given.color ?? '')) return bad('params.color must be one color as #RRGGBB, in capitals');
    if (feature === 'listing_set' && !LISTING_SHOTS.some((s) => s.id === given.shot)) return bad(`params.shot must be one of ${LISTING_SHOTS.map((s) => s.id).join(', ')}`);
    if (feature === 'listing_set' && modelId === KEEP_MODEL && LISTING_SHOTS.find((s) => s.id === given.shot)!.redraws) return bad('this shot redraws the product: the keep-exactly model cannot make it');
    // One product photo in, one picture of a grid of its views out: the grid is the page's (ANGLE_GRIDS), the frame is the one that fits it, and its prompt is checked with the other item prompts below.
    if (feature === 'angle_grid') {
      if (assetIds.length !== 1) return bad('the angle grid takes exactly one image: the product');
      const grid = ANGLE_GRIDS.find((g) => g.id === given.grid);
      if (!grid) return bad(`params.grid must be one of ${ANGLE_GRIDS.map((g) => g.id).join(', ')}`);
      if (ratio !== grid.ratio) return bad(`the ${grid.id} grid is ratio ${grid.ratio}`);
      if (!SEAMLESS_RESOLUTIONS.includes(given.resolution!)) return bad(`the angle grid is made at ${SEAMLESS_RESOLUTIONS.join(' or ')}`);
    }
    if (feature === 'print_fix' && assetIds.length !== 2) return bad('the print fix takes exactly two images: the photo to fix, then the design');
    if (feature === 'area_fix' && assetIds.length !== 2 && assetIds.length !== 3) return bad('the area fix takes two or three images: the photo to fix, its mask, then optionally the right design or product');
    if (feature === 'area_fix' && freePrompt === null) return bad('the area fix needs a prompt: what to draw in the painted area');
    // One square tile from a motif photo, a description or both: the worker's seam repairs roll the tile by a half and a quarter of its side (apps/worker/src/seamless.ts).
    if (feature === 'seamless_pattern') {
      if (assetIds.length > 1) return bad('the seamless pattern takes at most one image: the motif');
      if (assetIds.length === 0 && freePrompt === null) return bad('the seamless pattern needs a motif photo, a description or both');
      if (ratio !== '1:1') return bad('the seamless pattern is a square tile: ratio 1:1');
      if (!SEAMLESS_RESOLUTIONS.includes(given.resolution!)) return bad(`the seamless pattern is made at ${SEAMLESS_RESOLUTIONS.join(' or ')}`);
    }
    // One product photo, one effect, a 5 s vertical clip that ends on the photo itself (the end frame is the first image).
    if (feature === 'hook_effect') {
      if (assetIds.length !== 1) return bad('the hook effects app takes exactly one image: the product');
      if (!hookEffect(given.effect ?? '')) return bad('params.effect must be one of the hook effects');
      if (ratio !== HOOK_RATIO || durationSec !== HOOK_SECONDS) return bad(`a hook effect clip is ${HOOK_RATIO} and ${HOOK_SECONDS} seconds`);
      if (given.endAssetId !== assetIds[0]) return bad('params.endAssetId must be the product image: the clip ends on it');
    }
    // One clip in (checked to be a video below), changed by one quick edit, a swatch or a backdrop (whose prompt is checked next), or by the member's own words.
    if (edit) {
      if (assetIds.length !== (given.swap !== undefined ? 2 : 1) || presetId !== null) return bad('the video edit takes the clip to edit, then the new product photo with params.swap, and no preset');
      if ([given.color, given.background, given.swap].filter((v) => v !== undefined).length > 1) return bad('the video edit takes one of params.color, params.background and params.swap');
      if (given.swap !== undefined && given.swap !== 'product') return bad('params.swap must be product');
      if (given.color !== undefined && !RECOLOR_COLORS.some((c) => c.hex === given.color)) return bad(`params.color must be one of ${RECOLOR_COLORS.map((c) => c.hex).join(', ')}`);
      if (given.background !== undefined && !EDIT_BACKGROUNDS.some((b) => b.value === given.background)) return bad(`params.background must be one of ${EDIT_BACKGROUNDS.map((b) => b.value).join(', ')}`);
    }
    // The apps that write their own prompt per item take exactly that one (with the mockup pack's blank as the second image).
    const own = itemPrompt(feature, given, assetIds.length > 1, modelId);
    if (own !== undefined && (typeof freePrompt !== 'string' || freePrompt.trim() !== own)) return bad(`the prompt must be the one the ${ITEM[feature]} makes`);
    if (given.batch !== undefined && !isBatchId(given.batch)) return bad('params.batch must be a UUID');
    // A custom app's Run (api/custom-apps/[id]/run) is marked with the app's id, which popular.ts counts it under: the id must be an app of this workspace, sent with its own prompt.
    if (given.app !== undefined && !(await pool.query('select 1 from custom_apps where id = $1 and workspace_id = $2 and feature = $3 and prompt = $4', [given.app, g.workspaceId, feature, freePrompt?.trim() ?? null])).rowCount) {
      return bad('params.app must be a custom app of this workspace, run with its own prompt');
    }
    // The Fashion Model Generator's prompt is built from its traits (lib/fashion-model.ts), which are kept as the canonical JSON; the page's prompt must be that one.
    if (feature === 'fashion_model') {
      let traits: ReturnType<typeof parseFashionTraits> = null;
      try {
        traits = parseFashionTraits(JSON.parse(given.traits ?? 'null'));
      } catch {
        // not JSON: refused below
      }
      if (!traits) return bad('params.traits must be the traits of the model, as JSON');
      if (mentionsMinor(traits.extra)) return bad('the extra details may not mention a minor or an age under 18: the model is always an adult');
      if (typeof freePrompt !== 'string' || freePrompt.trim() !== fashionModelPrompt(traits)) return bad('the prompt must be the one the traits make');
      given.traits = JSON.stringify(traits);
    }
    if (given.format !== undefined && !isParamFormat(given.format)) return bad(`params.format must be one of ${PARAM_FORMATS.join(', ')}`);
    // Unboxing names its photos in the order sent (the model when there is one, the product, the packaging when there is one); Review lists 1 to 3 highlight lines, one per line.
    if (given.roles !== undefined || unboxing) {
      const roles = given.roles?.split(',');
      if (!unboxing || !(UNBOXING_ROLES as readonly string[]).includes(given.roles ?? '') || roles!.length !== assetIds.length) {
        return bad(`params.roles goes with the unboxing format and must be one of ${UNBOXING_ROLES.join(' | ')}, naming each of its photos`);
      }
    }
    if (given.highlights !== undefined || review) {
      const lines = given.highlights?.split('\n') ?? [];
      if (!review || lines.length < 1 || lines.length > MAX_HIGHLIGHTS || lines.some((l) => l.trim() === '' || l.length > MAX_HIGHLIGHT || /\p{Cc}/u.test(l))) {
        return bad(`params.highlights goes with the review format: 1 to ${MAX_HIGHLIGHTS} lines of text, one per line, each at most ${MAX_HIGHLIGHT} characters`);
      }
    }
    if (given.audio !== undefined && given.audio !== 'on' && given.audio !== 'off') return bad('params.audio must be on or off');
    if (given.quality !== undefined && !QUALITIES.includes(given.quality)) return bad(`params.quality must be one of ${QUALITIES.join(', ')}`);
    // A built-in hook or location, or the member's own or a company one (lib/choices.ts).
    for (const key of ['hook', 'location'] as const) {
      if (given[key] !== undefined && !(await findChoice(userId, g.workspaceId, key, given[key]))) return bad(`params.${key} must be one of the built-in ${key}s, your own or the company's`);
    }
    // The member's text kept for reuse: the brief, the own hook and the last shot are part of the prompt, which the model's limit holds below; the script is held
    // to what a clip can say, and the end text to what fits on the last frame.
    for (const [key, max] of [['brief', PROMPT_CEILING], ['script', ADVANCED_MAX_SCRIPT], ['hookText', MAX_HOOK], ['ending', MAX_ENDING], ['endText', MAX_END_TEXT]] as const) {
      if (given[key] !== undefined && given[key].length > max) return bad(`params.${key} may be at most ${max} characters`);
    }
    // A prompt section is one sentence the page put in the prompt (lib/marketing.ts sectionPrompt), so it is one line too.
    for (const key of ['hookText', 'ending'] as const) {
      if (given[key] !== undefined && (given[key].trim() === '' || /\p{Cc}/u.test(given[key]))) return bad(`params.${key} must be one line of text`);
    }
    if (feature === 'video' && presetId !== null && (given.hookText !== undefined || given.ending !== undefined)) return bad('params.hookText and params.ending go with a free prompt, not a preset');
    // One line of the member's own words, which the worker draws as they are.
    if (given.endText !== undefined && (given.endText.trim() === '' || /\p{Cc}/u.test(given.endText))) return bad('params.endText must be one line of text');
    if (given.endTextPos !== undefined && (given.endText === undefined || !(END_TEXT_POSITIONS as readonly string[]).includes(given.endTextPos))) {
      return bad(`params.endTextPos goes with params.endText and must be one of ${END_TEXT_POSITIONS.join(', ')}`);
    }
    if (given.script !== undefined && !advanced && !review) return bad('params.script is for Advanced and Review only');
    // The model's garment cap (13 on Nano Banana 2.1, 5 elsewhere, as on the page); the model's own max_images still holds the whole run below.
    const mostGarments = Math.min(garmentCap(modelId), assetIds.length - 1);
    if (given.garments !== undefined && !(/^[1-9]\d?$/.test(given.garments) && Number(given.garments) <= mostGarments)) {
      return bad(`params.garments must count the garment images (1 to ${mostGarments})`);
    }
    if (given.pose !== undefined && !poseOf(given.pose)) return bad('params.pose must be one of the Try On poses');
    // The PRD gives "an optional prompt, or one of the presets" for video: exactly one of the two. An image job has no presets, but Image Generation adds a style to its prompt.
    if (!motion && (isImage ? (presetId !== null && feature !== 'image') || (freePrompt === null && !Object.hasOwn(FEATURE_PROMPTS, feature)) : (presetId === null) === (freePrompt === null))) {
      return bad(isImage ? 'an image job takes a prompt and no preset (only the apps may omit the prompt, and only Image Generation takes a style)' : 'give either a presetId or a prompt, not both and not neither');
    }
    // The presets move the product in the image, the end frame is where the first image goes, and the reference endpoints that take audio need an image too.
    if (feature === 'video' && assetIds.length === 0 && (presetId !== null || given.endAssetId !== undefined || given.audioAssetIds !== undefined)) {
      return bad('a Run with no image takes a prompt, and no preset, end frame or audio');
    }
    // Background Changer takes a prompt (one image) or a reference image (two images), the schema says not both.
    if (feature === 'background_changer' && (assetIds.length > 1) === (freePrompt !== null)) return bad('Background Changer takes a prompt or a reference image (the second image), not both and not neither');
    if (typeof enhance !== 'boolean') return bad('enhance must be true or false');
    if (enhance && (!ENHANCE_FEATURES.includes(feature) || (presetId !== null && !isImage))) return bad('Enhance rewrites your own prompt in Create video, Image Generation and the video edit only');
    if (enhance && edit && own !== undefined) return bad('Enhance rewrites your own words, not a quick edit');
    if (typeof useBrand !== 'boolean') return bad('useBrand must be true or false');
    if (useBrand && !BRAND_FEATURES.includes(feature)) return bad('the brand kit is for Marketing Studio and Image Generation only');
    const written = freePrompt?.trim();
    const prompt = basePrompt(feature, written) ?? (motion ? '' : null);
    if (prompt !== null && ((prompt === '' && !motion) || prompt.length > PROMPT_CEILING)) return bad(`the prompt must have 1 to ${PROMPT_CEILING} characters`);
    const usable = await pool.query(
      `select a.id, a.mime, a.duration_ms, a.s3_key, a.bytes from assets a
        where a.id = any($1::text[]) and a.workspace_id = $3 and a.deleted_at is null and a.kind = 'input'
          and (a.owner_id = $2
               or exists (select 1 from jobs j where j.input_asset_ids @> array[a.id] and j.workspace_id = $3 and j.status = 'succeeded' and j.deleted_at is null and j.purged_at is null)
               or exists (select 1 from fashion_models f where f.asset_id = a.id and f.workspace_id = $3 and f.deleted_at is null and (f.user_id = $2 or f.shared)))`,
      [assetIds, userId, g.workspaceId],
    );
    if (usable.rowCount !== assetIds.length) return bad('one or more assets do not exist or cannot be used');
    const byId = new Map(usable.rows.map((r: { id: string; mime: string; duration_ms: number | null; s3_key: string; bytes: number }) => [r.id, r]));
    const isVideo = (i: number) => byId.get(assetIds[i] as string)!.mime.startsWith('video/');
    if (motion ? isVideo(0) || !isVideo(1) : edit ? !isVideo(0) || assetIds.slice(1).some((_, i) => isVideo(i + 1)) : assetIds.some((_, i) => isVideo(i))) {
      return bad(motion ? 'Motion Control needs the character image first, then the reference video' : edit ? 'the video edit takes a video: the clip to edit, then a product photo' : 'only Motion Control and the video edit take a video input');
    }
    // The clip's picture size and frame rate against the model's limits, as a reference video's are below.
    if (edit) {
      const clip = byId.get(assetIds[0] as string)!;
      const problem = await clipProblem(modelId as string, clip.s3_key, clip.bytes);
      if (problem) return bad(problem);
    }
    if (usable.rows.some((r: { mime: string }) => r.mime.startsWith('audio/'))) return bad('an audio clip goes in params.audioAssetIds, not assetIds');
    // Reference audio: the caller's own MP3 or WAV clips, comma-separated, each at least 2 s as on Fash (fal's floor is 1.8 or 2 s); the model's count and
    // total length are checked with the model below.
    if (given.audioAssetIds !== undefined) {
      const clips = given.audioAssetIds.split(',');
      const own = await pool.query(`select mime, duration_ms from assets where id = any($1::text[]) and owner_id = $2 and workspace_id = $3 and kind = 'input' and deleted_at is null`, [
        clips,
        userId,
        g.workspaceId,
      ]);
      if (new Set(clips).size !== clips.length || own.rowCount !== clips.length || own.rows.some((r) => !r.mime.startsWith('audio/'))) return bad('params.audioAssetIds must list your own audio clips, separated by commas');
      if (own.rows.some((r) => r.duration_ms < MIN_AUDIO_MS)) return bad('each audio clip must last at least 2 seconds');
    }
    // The reference video is the caller's own MP4 or MOV clip, on Advanced only (whether the model takes one, and its length and size, are checked with the model below).
    if (given.videoAssetId !== undefined) {
      if (!advanced) return bad('params.videoAssetId is for Advanced only');
      const clip = await pool.query(`select mime, s3_key, bytes from assets where id = $1 and owner_id = $2 and workspace_id = $3 and kind = 'input' and deleted_at is null`, [
        given.videoAssetId,
        userId,
        g.workspaceId,
      ]);
      if (!clip.rows[0]?.mime.startsWith('video/')) return bad('params.videoAssetId must be one of your own videos');
      // Its picture size and frame rate (clipProblem, read here, outside the lock) on the row of a duplicate pair the job will run on (servingRow), which takes the video where the named row may not.
      const runsOn = await servingRow(pool, modelId, feature, jobNeed({ aspect: ratio as string, duration_s: durationSec as number, input_asset_ids: assetIds as string[], params: given }));
      const problem = await clipProblem(runsOn, clip.rows[0].s3_key, clip.rows[0].bytes);
      if (problem) return bad(problem);
    }
    // The end frame is the caller's own image, or one of the Run's images (a clip that loops), which the check above already allowed: a company example's
    // photo is not the member's own (whether the model takes one is checked with the model below).
    if (given.endAssetId !== undefined) {
      const mime: string | undefined = assetIds.includes(given.endAssetId)
        ? byId.get(given.endAssetId)?.mime
        : (await pool.query(`select mime from assets where id = $1 and owner_id = $2 and workspace_id = $3 and kind = 'input' and deleted_at is null`, [given.endAssetId, userId, g.workspaceId])).rows[0]?.mime;
      if (!mime?.startsWith('image/')) return bad('params.endAssetId must be one of your own images');
    }
    const clipId = motion ? assetIds[1] : edit ? assetIds[0] : undefined;
    const length = clipId !== undefined ? Math.ceil(byId.get(clipId as string)!.duration_ms! / 1000) : (durationSec as number);
    // A style's prompt joins the member's under the lock below; their own words stay the brief, as History and Reuse read them.
    if (given.orientation !== undefined && given.orientation !== 'video' && given.orientation !== 'image') return bad('params.orientation must be video or image');
    if (given.orientation === 'image' && length > MOTION_IMAGE_MAX_SEC) return bad(`with the orientation of the image the reference video may last at most ${MOTION_IMAGE_MAX_SEC} seconds`);
    const kept = isImage && presetId !== null ? { ...(params as Record<string, string>), brief: written! } : (params as Record<string, string>);
    spec = { assetIds, modelId, presetId, prompt, ratio, durationSec: isImage ? 0 : length, storeId: storeId as string | null, feature, params: kept, enhance, useBrand };
  }

  const id = crypto.randomUUID();
  const fal = await falBalance();
  // Read before the lock: a twin retry ranks the models by score (retryTwin), a whole-table count.
  const twinStats = onTwin ? await modelStats(null) : undefined;
  const refused = await withTransaction(pool, async (tx): Promise<Response | null> => {
    // One writer at a time, so two Runs cannot both take the last daily slot or the last dollars of the month.
    await tx.query(`select pg_advisory_xact_lock(hashtext('caps'))`);
    // A batch app's Run is counted under the lock, so its jobs sent in parallel cannot pass the limits together; a deleted job was sent all the same.
    // A retry or a rerun copies its job's batch id but is not a new job of that Run.
    if (spec?.params.batch !== undefined) {
      const sent = (
        await tx.query(
          `select count(*)::int as jobs, count(*) filter (where feature = 'mockup_pack' and cardinality(input_asset_ids) > 1)::int as blanks,
                  count(*) filter (where input_asset_ids[1] = $4)::int as own, count(distinct input_asset_ids[1])::int as photos
             from jobs where user_id = $1 and workspace_id = $2 and params->>'batch' = $3`,
          [userId, g.workspaceId, spec.params.batch, spec.assetIds[0] ?? null],
        )
      ).rows[0] as { jobs: number; blanks: number; own: number; photos: number };
      if (sent.jobs >= MAX_BATCH) return bad(`a Run (params.batch) takes at most ${MAX_BATCH} jobs`);
      if (spec.feature === 'pose_generator' && sent.own >= MAX_POSES) return bad(`a pose generator Run (params.batch) takes at most ${MAX_POSES} poses per model photo`);
      if (spec.feature === 'pose_generator' && sent.own === 0 && sent.photos >= MAX_MODELS) return bad(`a pose generator Run (params.batch) takes at most ${MAX_MODELS} model photos`);
      if ((spec.feature === 'product_recolor' || spec.feature === 'listing_set') && sent.jobs >= MAX_PICTURES) return bad(`a ${spec.feature === 'product_recolor' ? 'product recolor' : 'listing set'} Run (params.batch) takes at most ${MAX_PICTURES} pictures`);
      if (sent.jobs > 0 && (sent.blanks > 0 || (spec.feature === 'mockup_pack' && spec.assetIds.length > 1))) return bad('with a blank product photo the mockup pack makes one product per Run');
    }
    // The model, preset, store and assets are read under the lock, so one disabled or hidden meanwhile is refused.
    let s = spec;
    let original: { team_id: string; provider: string; prompt: string; enhanced_prompt: string | null; retry_of: string | null } | undefined;
    if (retryOf !== null || rerunOf !== null) {
      const o = (await tx.query('select user_id, team_id, store_id, status, error, retry_of, input_asset_ids, model, provider, preset_id, prompt, enhance, enhanced_prompt, aspect, duration_s, feature, params, deleted_at from jobs where id = $1 and workspace_id = $2', [retryOf ?? rerunOf, g.workspaceId])).rows[0];
      if (rerunOf !== null) {
        // Someone else's job, or one in the trash, is not found; the rest is a new Run like any other, so the caps, the estimate and the ledger below apply in full.
        if (!o || o.user_id !== userId || o.deleted_at !== null) return Response.json({ error: 'the job to rerun does not exist' }, { status: 404 });
        if (o.status !== 'succeeded') return Response.json({ error: 'only a succeeded job can be rerun' }, { status: 409 });
      } else {
        if (!o) return Response.json({ error: 'the job to retry does not exist' }, { status: 404 });
        if (o.user_id !== userId) return Response.json({ error: 'only the owner of a job may retry it' }, { status: 403 });
        if (!['failed', 'timed_out', 'failed_unknown'].includes(o.status)) return Response.json({ error: 'only a failed job can be retried' }, { status: 409 });
        if (o.retry_of !== null || (await tx.query('select 1 from jobs where retry_of = $1 and workspace_id = $2', [retryOf, g.workspaceId])).rowCount) {
          return Response.json({ error: 'a job can be retried only once, and a retry cannot be retried' }, { status: 409 });
        }
      }
      let modelId: string = o.model;
      if (onTwin) {
        if (!TWIN_REASONS.includes(providerRefusal(o.error)?.reason as string)) return Response.json({ error: 'only a job refused for a real person or its sound can be retried on its twin' }, { status: 409 });
        const twin = await retryTwin(tx, o, providerRefusal(o.error)?.reason, { stats: twinStats, credit: await falCreditUsd(tx, fal) });
        if (!twin) return Response.json({ error: 'the job has no enabled twin model' }, { status: 409 });
        // The button named a model and its price; one that no longer comes first (its score or the enabled models moved) is not run in its place.
        if (twinModel !== null && twinModel !== twin.id) return Response.json({ error: 'the suggested model changed: reload to see the new one and its price' }, { status: 409 });
        modelId = twin.id;
      }
      // A rerun is a new Run: it names the cheaper row of a pair (the job may have run on the dearer one), and a store hidden since is dropped, as Reuse does.
      // A retry or a rerun also drops a store the caller may no longer pick (another billing team's, lib/billing.ts), so the job never bills that team.
      if (rerunOf !== null && o.retry_of === null) modelId = (await tx.query('select coalesce(twin_of, id) as id from model_configs where id = $1', [o.model])).rows[0]?.id ?? o.model;
      const keepStore = o.store_id === null || (await tx.query(`select 1 from stores s where s.id = $1 and s.workspace_id = $2 and ($3 or not s.hidden) and ${storeAllowed('s', '$4')}`, [o.store_id, g.workspaceId, rerunOf === null, userId])).rowCount;
      const storeId = keepStore ? o.store_id : null;
      s = { assetIds: o.input_asset_ids, modelId, presetId: o.preset_id, prompt: o.prompt, ratio: o.aspect, durationSec: o.duration_s, storeId, feature: o.feature, params: o.params, enhance: o.enhance, useBrand: false };
      original = o;
    }
    const { assetIds, modelId: named, presetId, prompt: freePrompt, ratio, durationSec, storeId, feature, enhance, useBrand } = s!;
    // A retry's prompt already carries the brand block it was sent with, so the brand is added to a new Run only.
    let params = s!.params;
    const isImage = !VIDEO_FEATURES.includes(feature);
    // A new video Run on one model of a duplicate pair runs on the row of the pair that can make it (migration 0078), and so does a rerun of a job that was not a twin retry; a retry keeps the row it names.
    const asNewRun = !original || (rerunOf !== null && original.retry_of === null);
    const modelId =
      !asNewRun || isImage
        ? named
        : await servingRow(tx, named, feature, jobNeed({ aspect: ratio, duration_s: durationSec, input_asset_ids: assetIds, params }));
    // A new Run was checked before the lock and a retry never was, so both look again: an image deleted meanwhile is refused.
    const clips = params.audioAssetIds?.split(',') ?? [];
    // A Set: the end frame may be the first image again, for a clip that loops.
    const inputs = [...new Set([...assetIds, ...(params.endAssetId ? [params.endAssetId] : []), ...(params.videoAssetId ? [params.videoAssetId] : []), ...clips])];
    const live = await tx.query('select 1 from assets where id = any($1::text[]) and workspace_id = $2 and deleted_at is null', [inputs, g.workspaceId]);
    if (live.rowCount !== inputs.length) {
      return rerunOf !== null ? Response.json({ error: 'Không chạy lại được: ảnh hoặc video đầu vào của lượt này đã bị xoá.' }, { status: 409 }) : bad('one or more assets were deleted');
    }
    const model = (await tx.query('select enabled, provider, endpoint, kind, features, ratios, thinking_levels, durations_sec, max_images, max_prompt_chars, usd_per_second, image_prices, thinking_prices from model_configs where id = $1', [modelId])).rows[0];
    if (!model?.enabled) return bad('the model does not exist or is not enabled');
    // The storyboard's seamless video row lists only 'storyboard', so no picker offers it; it runs as a video clip of a board's clip batch (api/storyboards/[id]/seamless).
    const offers = model.features.includes(feature) || (feature === 'video' && params.batch !== undefined && model.features.includes('storyboard'));
    if (model.kind !== (isImage ? 'image' : 'video') || !offers) return bad('the model does not offer this feature');
    // Only the board's button makes a seamless video its board's (it keeps the job's id), at today's price and caps; a copy from History would be no board's.
    if (original && model.features.includes('storyboard')) return Response.json({ error: 'Video liền mạch không thử lại hay chạy lại được ở đây. Hãy mở kịch bản và bấm Làm video liền mạch.' }, { status: 409 });
    // Each hook effect runs only on the endpoint it was probed on, for a Run, a retry and a rerun alike; a retry or rerun of a job whose effect was removed since is refused.
    const effect = feature === 'hook_effect' ? hookEffect(params.effect ?? '') : undefined;
    if (feature === 'hook_effect' && !effect) return Response.json({ error: 'this effect is no longer offered' }, { status: 409 });
    if (effect && model.endpoint !== effect.endpoint) return bad('the effect runs on its own model');
    if ((feature === 'image' || feature === 'fashion_model' || feature === 'seamless_pattern') && assetIds.length === 0 && !textToImage(model)) return bad('the model needs at least one input image');
    // A retry copies a Run this check already passed.
    if (!original && feature === 'video' && assetIds.length === 0 && !videoInputs(model.endpoint).textOnly) return bad('the model needs at least one input image');
    if (feature === 'video' && ratio === 'auto' && assetIds.length === 0) return bad('ratio auto follows the input image, so it needs an image');
    // What the model takes is read for the request the worker will make: with a reference video that is the video-to-video sibling where the row has one (Kling O3 Pro).
    const takesNow = videoInputs(model.endpoint, params.videoAssetId !== undefined);
    if (params.endAssetId !== undefined && !takesNow.endFrame) return bad(takesNow.endFrame !== videoInputs(model.endpoint).endFrame ? 'the model takes no end frame together with a reference video' : 'the model does not take an end frame');
    const endMax = takesNow.endMaxSec;
    if (params.endAssetId !== undefined && endMax !== null && durationSec > endMax) return bad(`the model takes an end frame on clips of at most ${endMax} seconds`);
    const endImages = takesNow.endMaxImages;
    if (params.endAssetId !== undefined && endImages !== null && assetIds.length > endImages) return bad(`the model takes an end frame with at most ${endImages} image${endImages === 1 ? '' : 's'}`);
    if (clips.length > 0) {
      const takes = takesNow.audioClips;
      const ms = (await tx.query('select coalesce(sum(duration_ms), 0)::int as ms from assets where id = any($1::text[]) and workspace_id = $2', [clips, g.workspaceId])).rows[0].ms as number;
      if (!takes || clips.length > takes.max || ms > takes.seconds * 1000) return bad(takes ? `the model takes at most ${takes.max} audio clips, ${takes.seconds} seconds in all` : 'the model does not take reference audio');
    }
    // The reference video: the model must take one, the clip must fit its length and size, and the images fit with it (Kling O3 allows 4 in all); its seconds, rounded up, price the Run.
    let refSec = 0;
    if (params.videoAssetId !== undefined) {
      const takes = videoInputs(model.endpoint).videoRefs;
      if (!takes) return bad('the model does not take a reference video');
      if (takes.silent && params.audio === 'on') return bad('the model makes no sound with a reference video; send params.audio off');
      const clip = (await tx.query('select duration_ms, bytes from assets where id = $1 and workspace_id = $2', [params.videoAssetId, g.workspaceId])).rows[0] as { duration_ms: number | null; bytes: number };
      if (clip.duration_ms === null || clip.duration_ms < takes.minSec * 1000 || clip.duration_ms > takes.maxSec * 1000) return bad(`the reference video must last ${takes.minSec} to ${takes.maxSec} seconds on this model`);
      if (takes.maxMb !== null && clip.bytes > takes.maxMb * 1024 * 1024) return bad(`the reference video may be at most ${takes.maxMb} MB on this model`);
      if (takes.maxImages !== null && assetIds.length > takes.maxImages) return bad(`the model takes at most ${takes.maxImages} images with a reference video`);
      refSec = Math.ceil(clip.duration_ms / 1000);
    }
    // The video edit's clip within the length and size its endpoint takes; its seconds, rounded up, are the job's duration, which the row must allow (below).
    if (feature === 'video_edit') {
      const takes = videoInputs(model.endpoint).videoRefs;
      if (!takes) return bad('the model does not edit a clip');
      const clip = (await tx.query('select duration_ms, bytes from assets where id = $1 and workspace_id = $2', [assetIds[0], g.workspaceId])).rows[0] as { duration_ms: number | null; bytes: number };
      if (clip.duration_ms === null || clip.duration_ms < takes.minSec * 1000 || clip.duration_ms > takes.maxSec * 1000) return bad(`the clip must last ${takes.minSec} to ${takes.maxSec} seconds on this model`);
      if (takes.maxMb !== null && clip.bytes > takes.maxMb * 1024 * 1024) return bad(`the clip may be at most ${takes.maxMb} MB on this model`);
      if (assetIds.length - 1 > (takes.maxImages ?? 0)) return bad('the model takes no product photo with the clip');
    }
    // Own keys only, with a plain decimal price: `in` would also accept "constructor" and friends.
    const prices = isImage ? imagePricesFor(model, params.thinking, params.quality) : {};
    const imagePrice = isImage && Object.hasOwn(prices, params.resolution!) ? String(prices[params.resolution!]) : null;
    // Marketing Studio offers 9:16, 1:1 and 16:9 only (api/models), though its rows list more.
    if (feature === 'marketing' && ![...ASPECTS, '16:9'].includes(ratio as never)) return bad('Marketing Studio takes the ratios 9:16, 1:1 and 16:9');
    // A video edit's row counts its clip; its product photos were held to its endpoint above.
    if (!model.ratios.includes(ratio) || !(isImage ? imagePrice !== null && /^\d+(\.\d+)?$/.test(imagePrice) : model.durations_sec.includes(durationSec)) || (feature === 'video_edit' ? 1 : assetIds.length) > model.max_images) {
      return bad(isImage ? 'the model does not allow this ratio, resolution or number of images' : 'the model does not allow this ratio, duration or number of images');
    }
    if (params.thinking !== undefined && !model.thinking_levels.includes(params.thinking)) {
      return bad(model.thinking_levels.length > 0 ? `params.thinking must be one of ${model.thinking_levels.join(', ')} on this model` : 'the model has no thinking level');
    }
    // A hook effect's retry or rerun sends the effect's prompt as it is now, so an effect reworded since never reruns the old text.
    let prompt = effect?.prompt ?? original?.prompt ?? freePrompt;
    if (!original) {
      if (presetId !== null) {
        // A Create preset on Create video, an Image Generation style on an image job: never the other page's.
        const preset: string | undefined = (await tx.query('select prompt from presets where id = $1 and enabled and feature = $2', [presetId, isImage ? 'image' : 'video'])).rows[0]?.prompt;
        if (preset === undefined) return bad('the preset does not exist or is not enabled');
        prompt = isImage ? `${freePrompt}\n\n${preset}` : preset;
      }
      const store = storeId === null ? null : (await tx.query(`select brand_voice as "brandVoice", brand_colors as "brandColors", brand_tagline as "brandTagline", ${storeAllowed('s', '$3')} as allowed from stores s where id = $1 and workspace_id = $2 and not hidden`, [storeId, g.workspaceId, userId])).rows[0];
      if (storeId !== null && !store) return bad('the store does not exist or is hidden');
      if (store && !store.allowed) return Response.json({ error: 'a member of a billing team runs jobs only for the stores of their team', code: STORE_TEAM_CODE }, { status: 403 });
      // The brand kit goes after the member's words and the style, into the stored prompt, so History, Retry and the worker all see what the provider got;
      // `params.brand` marks it for the switch's memory, and on Image Generation the member's own words stay the one brief (a style already set it).
      const branded = useBrand && store && prompt ? withBrand(prompt, store, feature) : prompt;
      if (branded !== prompt) {
        params = { ...params, brand: 'on', ...(feature === 'image' && params.brief === undefined && { brief: freePrompt! }) };
        prompt = branded;
      }
    }
    // Checked here, before anything is reserved, rather than refused by the provider after the money is held. A retry sends the prompt it was checked with; a rerun, a Run and a retry on another model check it against that model's limit.
    if (retryOf === null || onTwin) {
      const limit = promptLimit(model.max_prompt_chars);
      if (prompt && prompt.length > limit) return bad(`the prompt may be at most ${limit} characters on this model`);
    }
    // A retry on the twin goes to the twin's provider, not the failed job's.
    const provider = onTwin || rerunOf !== null ? model.provider : (original?.provider ?? model.provider);
    const perSecond = isImage ? null : usdPerSecondFor({ endpoint: model.endpoint, usdPerSecond: model.usd_per_second }, params.audio);
    if (!isImage && perSecond === undefined) return bad('the model cannot generate audio');
    // What a model that bills an image by its shape gets: the photos as uploaded, then the end frame. A hook effect's photo and its end frame at 480p stay under H3's free tokens at any shape, so its photo counts as one of unknown size.
    const sizes = isImage ? [] : [...(feature === 'hook_effect' ? assetIds.map(() => null) : await imageSizes(tx, assetIds, g.workspaceId)), ...(params.endAssetId ? [null] : [])];
    const estimate = isImage ? ((Number(imagePrice) + extraInputUsd(model.endpoint, assetIds.length)) * callsPerJob(feature)).toFixed(4) : videoRunUsd(model.endpoint, perSecond!, durationSec, sizes, refSec);
    // A paid storyboard route's job may not cost more than its share of the total its agent confirmed: a price risen since is refused, with nothing reserved.
    const ceiling = chargedRequests.get(request);
    if (ceiling !== undefined && provider !== 'mock' && Number(estimate) > Number(ceiling) + 1e-9) return Response.json({ error: 'confirm_stale', estimateUsd: estimate }, { status: 409 });
    // Under the same lock, so two Runs cannot both spend fal's last dollars.
    const credit = await falCreditUsd(tx, fal);
    // A new Run takes the row the pickers offer of a pair of duplicate models; a retry copies a Run that was offered. The fal lock is read on video only (the one fal row with a twin is Veo).
    if (asNewRun && !(await offeredNow(tx, named, (v) => v.kind === 'video' && v.usd_per_second !== null && overCredit(v.provider, estimateUsd(v.usd_per_second, durationSec), credit)))) {
      return bad('the model is not offered now: its duplicate twin serves in its place');
    }
    // The price the member was shown is what they agreed to: a higher one now is refused with the new price, before the caps and with nothing reserved.
    if (maxUsd !== null && Number(estimate) > (maxUsd as number)) {
      return Response.json({ error: `Giá đã thay đổi: lượt chạy lại này bây giờ khoảng $${Number(estimate).toFixed(2)}. Hãy kiểm tra lại giá.`, estimateUsd: estimate }, { status: 409 });
    }
    // A mock job books 0 USD (see the ledger), so it adds nothing to the monthly cap.
    // A seamless video takes a daily clip per scene (one input still each), as limits.ts dayClips counts it, for a Run, a retry and a rerun alike.
    const cap = await checkCaps(tx, userId, provider === 'mock' ? '0' : estimate, undefined, feature, model.features.includes('storyboard') ? assetIds.length : 1);
    if (cap) return Response.json({ error: CAP_MESSAGES[cap] }, { status: 429 });
    if (overCredit(provider, estimate, credit)) {
      // The fal balance is the company's figure: another workspace is told only that it does not suffice.
      const left = g.workspaceId === COMPANY_WORKSPACE_ID ? `chỉ còn $${Math.max(0, Number(credit)).toFixed(2)}, không đủ` : 'không đủ credits';
      return Response.json({ error: `fal.ai ${left} cho lần chạy này (khoảng $${Number(estimate).toFixed(2)}). Hãy chọn model rẻ hơn hoặc báo Admin nạp thêm credits.` }, { status: 429 });
    }
    const charged = await agentCharge(tx, agent, provider === 'mock' ? '0' : estimate, { status: 201, body: { id, status: 'queued' } });
    if (charged) return charged;
    await tx.query(
      // A retry keeps the original's brief, so it is not rewritten (and paid for) again.
      // A retry or rerun is of a job of this workspace (it is not found in another), so it keeps the original's workspace.
      // The session's connection, not `agent`: a paid storyboard route's job (chargedRequests) has no confirm of its own but is still that connection's spend.
      `insert into jobs (id, user_id, team_id, store_id, retry_of, feature, model, provider, preset_id, prompt, aspect, duration_s, params, input_asset_ids, is_mock, enhance, enhanced_prompt, workspace_id, api_token_id)
       values ($1, $2, coalesce($3, (select team_id from users where id = $2)), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17, $18, $19)`,
      [id, userId, (rerunOf === null && original?.team_id) || null, storeId, retryOf, feature, modelId, provider, presetId, prompt, ratio, durationSec, JSON.stringify(params), assetIds, provider === 'mock', enhance, original?.enhanced_prompt ?? null, g.workspaceId, g.session.agent?.tokenId ?? null],
    );
    // Remember this as the caller's most recently used store, so it leads their picker next time and is the default choice.
    if (storeId !== null)
      await tx.query(`insert into user_stores (user_id, store_id, last_used_at) values ($1, $2, now()) on conflict (user_id, store_id) do update set last_used_at = now()`, [userId, storeId]);
    await reserve(tx, id, estimate);
    await fillInputSlots(tx, id); // the uploaded-photos picker files each photo under the slot it was first run from
    return null;
  });
  if (refused) return refused;
  // The row is already queued: if the send fails, the worker's reconcile loop sends it later.
  try {
    await (await boss()).send(VIDEO_QUEUE, { jobId: id }, videoSendOptions(userId, id));
  } catch (e) {
    console.error(`Could not send job ${id} to the queue:`, e);
  }
  return Response.json({ id, status: 'queued' }, { status: 201 });
}
