// The video worker (plan M.2): a pg-boss consumer that admits jobs against the 2-per-user and 5-global limits, submits them to
// the provider once, and a reconcile loop that is the only code polling providers and finishing jobs.
// The jobs table is the source of truth: rows survive restarts, pg-boss state does not.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import type { Enhancer } from '@cvs/core/enhance';
import { bookLlm, close24h, lateBill, type LedgerPool, release, settle, withTransaction } from '@cvs/core/ledger';
import { type ImageModelConfig, imagePricesFor, type ModelConfig, MOTION_IMAGE_MAX_SEC, promptLimit, usdPerSecondFor, usdPerSecondWithVideo } from '@cvs/core/models';
import { videoInputs } from '@cvs/core/providers/fal';
import { ImageReadError, ProviderHttpError } from '@cvs/core/providers/http';
import type { ImageProvider, ImageProviderJob, ImageSubmitRequest, ProviderJob, ProviderStatus, SubmitRequest, VideoProvider } from '@cvs/core/providers';
import type { QcChecker } from '@cvs/core/qc';
import { ANALYZE_QUEUE, ANALYZE_QUEUE_OPTIONS, type AnalyzeJobData, COMPRESS_QUEUE, COMPRESS_QUEUE_OPTIONS, type CompressJobData, PURGE_CRON, PURGE_QUEUE, QC_QUEUE, QC_QUEUE_OPTIONS, type QcJobData, REFRAME_QUEUE, REFRAME_QUEUE_OPTIONS, type ReframeJobData, REMAKE_QUEUE, REMAKE_QUEUE_OPTIONS, type RemakeJobData, STORYBOARD_QUEUE, STORYBOARD_QUEUE_OPTIONS, type StoryboardJobData, storyboardSendOptions, SUGGEST_QUEUE, SUGGEST_QUEUE_OPTIONS, type SuggestJobData, TURNTABLE_QUEUE, TURNTABLE_QUEUE_OPTIONS, type TurntableJobData, turntableKey, VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS, type VideoJobData, videoSendOptions } from '@cvs/core/queue';
import type { Suggester } from '@cvs/core/suggest';
import { insertAssets } from '@cvs/db/assets';
import { createDb, type createPool } from '@cvs/db/client';
import { type Job, PgBoss } from 'pg-boss';
import { burnEndText, closestRatio, ensureH264, extractPoster, probeSeconds, probeSize, probeVideoSeconds, sniffImage } from './media';
import { compressVideoAsset } from './compress';
import { purgeAgentConfirms, purgeDeletedClips } from './purge';
import { fakeChecker, qcFeatures, qcTarget, runQc } from './qc';
import { reframeVideoAsset } from './reframe';
import { faceMatch } from './face';
import { dropPreview, storePreview } from './preview';
import { deleteObject, getObject, putObject } from './storage';
import { closeStaleAnalyses, reaAnalyzeEnabled, runReaAnalyze } from './analyze';
import { closeStaleRemakes, reaRemakeEnabled, runRemake, takeOverRemakes } from './remake';
import { AREA_REF_JOB, createAreaRef } from './area-ref';
import { createPrintTrue, PRINT_TRUE_JOB, PRINT_TRUE_PRODUCTS } from './print-true';
import { createSeamless, SEAMLESS_JOB } from './seamless';
import { closeStoryboards, joinDueAfter, runStoryboardJoin, runStoryboardWrite, type StoryboardWriter } from './storyboard';
import { runSuggestion } from './suggest';
import { stitchTurntable, turntableDue } from './turntable';

export interface WorkerOptions {
  /** How long a job waits before it asks for a slot again. */
  admissionSleepMs: number;
  /** How often a handler re-reads its job while the provider runs it. */
  waitPollMs: number;
  reconcileEveryMs: number;
  heartbeatEveryMs: number;
  /** A worker without a beat for this long is gone, and its submitting jobs are lost. */
  heartbeatStaleMs: number;
  /** A job not finished this long after it started running is timed out. */
  runTimeoutMs: number;
  /** A result the provider reports this long or less after the job was given up on (timed out or lost) is still delivered; after it, the result is only billed. */
  lateDeliveryMs: number;
  /** A queued job without a live pg-boss job is sent again after this long. */
  resendAfterMs: number;
  /** A Vertex image job Google still refuses with 429 after the adapter's retries goes back to queued; a round of retries that ends more than this long after the job was created fails it unbilled. */
  requeue429Ms: number;
  requeue5xxMs: number;
  perUserLimit: number;
  globalLimit: number;
  pollingIntervalSeconds: number;
  /** How long stop() waits for the submits in flight before it cuts them: a submit cut short is a provider job that is billed and lost. */
  drainMs: number;
  /** The waits between the attempts to save a submitted job's provider id, which the provider has billed: long enough to outlast a Postgres restart or a full pool. */
  saveIdRetryMs: number[];
}

export const DEFAULT_OPTIONS: WorkerOptions = {
  admissionSleepMs: 5_000,
  waitPollMs: 2_000,
  reconcileEveryMs: 15_000,
  heartbeatEveryMs: 10_000,
  heartbeatStaleMs: 60_000,
  // BytePlus Seedance 2.0 took 627 s for one 5 s 720p clip in the 2026-11-04 canary, so 10 minutes cut real jobs short.
  runTimeoutMs: 20 * 60_000,
  lateDeliveryMs: 2 * 60 * 60_000,
  resendAfterMs: 30_000,
  // About five rounds of the adapter's 429 retries (up to about 3 min each, vertex.ts) before the member is told; an image takes 6 to 8 s.
  requeue429Ms: 15 * 60_000,
  // Room for one more run or two of a clip that fails in about a minute; a longer outage is told to the member, who can pick another model.
  requeue5xxMs: 3 * 60_000,
  perUserLimit: 2,
  globalLimit: 5,
  pollingIntervalSeconds: 2,
  // Vertex's longest submit: 4 calls of 300 s with up to three 60 s waits after a 429 (vertex.ts), 1,380 s. cvs-worker.service's TimeoutStopSec (1,500 s) is above it.
  // A seamless pattern's submit makes up to three such Vertex calls (seamless.ts), so in the worst case it outlasts the drain and ends failed_unknown with its estimate.
  drainMs: 1_400_000,
  // About 60 s in all; drainMs covers it on a stop.
  saveIdRetryMs: [1_000, 2_000, 4_000, 8_000, 15_000, 30_000],
};

export interface WorkerDeps {
  pool: ReturnType<typeof createPool>;
  connectionString: string;
  /** Adapters by provider name; a job whose model is of kind image uses `imageProviders`. */
  providers: Partial<Record<string, VideoProvider>>;
  imageProviders?: Partial<Record<string, ImageProvider>>;
  /** Rewrites a job's prompt when the member left Enhance on; without it (no fal key) the prompt goes as written. */
  enhance?: Enhancer;
  /** Writes Marketing Studio suggestions; without it (no fal key) every run fails at once. */
  suggest?: Suggester;
  /** Checks the product in the image results of the features CVS_QC_FEATURES lists (qc.ts); without it (no fal key) no job is checked. */
  qc?: QcChecker;
  /** Writes storyboard scenes (storyboard.ts); without it (no OpenAI or fal key) every write fails. */
  storyboard?: StoryboardWriter;
  options?: Partial<WorkerOptions>;
}

export interface RunningWorker {
  id: string;
  /** One reconcile pass now (or the one already running). */
  reconcile(): Promise<void>;
  stop(): Promise<void>;
}

const log = (what: string, e: unknown) => console.error(`worker: ${what}:`, e instanceof Error ? e.message : e);

/** The input whose frame the result keeps, by the order the pages send (lib/apps.ts slots): Try On's person, Background Changer's photo, the pose generator's model photo (its pose photo comes second), product recolor's product photo (its only input, so a new colour keeps the framing) and the print fix's photo (its design comes second) come first, a swap's target, Jewelry Try-On's wearer and the mockup pack's blank (else its design) last. */
const KEPT_INPUT: Partial<Record<string, 0 | -1>> = { try_on: 0, background_changer: 0, pose_generator: 0, product_recolor: 0, print_fix: 0, character_swap: -1, model_swap: -1, face_swap: -1, jewelry_try_on: -1, lingerie_try_on: -1, mockup_pack: -1 };

/** The longest a result waits for its face score before it is delivered without one (a score takes 0.3 to 1 s). */
const FACE_SCORE_MS = 15_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    p.then(resolve, reject);
  });
}

async function download(url: string, to: string, provider: string): Promise<void> {
  if (url.startsWith('file:')) {
    if (provider !== 'mock') throw new Error('only the mock provider may return a file URL');
    return copyFile(fileURLToPath(url), to);
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as WebReadableStream), createWriteStream(to));
}

export async function startWorker(deps: WorkerDeps): Promise<RunningWorker> {
  const { pool, providers } = deps;
  const imageProviders = deps.imageProviders ?? {};
  const o: WorkerOptions = { ...DEFAULT_OPTIONS, ...deps.options };
  const db = createDb(pool);
  const id = `worker-${randomUUID()}`;
  const stopping = new AbortController();
  /** Aborted when stop() begins: nothing new is admitted, reconciled or converted, while the submits in flight get drainMs before `stopping` cuts them. */
  const draining = new AbortController();
  /** Jobs this process is submitting right now. */
  const submitting = new Set<string>();
  /** A seamless pattern's calls run at submit; its tile waits here (and in MinIO) for status, as a Vertex outcome does. */
  const seamless = createSeamless({ put: putObject, get: getObject, delete: deleteObject });
  /** An area fix with a reference goes to fal on a crop and is pasted back at status (area-ref.ts); without a fal adapter there is none. */
  const areaRef = imageProviders.fal ? createAreaRef(imageProviders.fal, (id) => readAsset(id)) : undefined;
  /** A mockup pack product printed from the design file has its scene drawn by its model's adapter and the design printed in at status (print-true.ts). */
  const printTrue = Object.fromEntries(Object.entries(imageProviders).flatMap(([name, p]) => (p ? [[name, createPrintTrue(p, (id) => readAsset(id))] as const] : [])));

  const boss = new PgBoss({ connectionString: deps.connectionString, max: 4 });
  boss.on('error', (e) => log('pg-boss', e));

  /**
   * `audio` is the job's params.audio: with 'on' the price is the endpoint's audio price, which the API checked exists. `job` carries the reference video of
   * Marketing Studio Advanced (params.videoAssetId) and the clip's own duration: the rate then includes the video's billed seconds, as the jobs API estimated.
   */
  async function loadModel(modelId: string, audio?: string, job?: { videoAssetId?: string; durationSec: number }): Promise<ModelConfig> {
    const { rows } = await pool.query('select * from model_configs where id = $1', [modelId]);
    const r = rows[0];
    if (!r || r.usd_per_second == null || r.max_images == null || r.output_resolution == null) throw new Error(`model ${modelId} has no price or limits`);
    const rate = usdPerSecondFor({ endpoint: r.endpoint, usdPerSecond: r.usd_per_second }, audio) ?? r.usd_per_second;
    const refMs: number | null = job?.videoAssetId ? ((await pool.query('select duration_ms from assets where id = $1', [job.videoAssetId])).rows[0]?.duration_ms ?? null) : null;
    return {
      id: r.id, provider: r.provider, endpoint: r.endpoint, label: r.label, ratios: r.ratios, durationsSec: r.durations_sec, maxImages: r.max_images,
      outputResolution: r.output_resolution, usdPerSecond: Number(refMs && job ? usdPerSecondWithVideo(r.endpoint, rate, job.durationSec, Math.ceil(refMs / 1000)) : rate), billedAmountField: r.billed_amount_field, sources: r.sources,
    };
  }

  async function readAsset(id: string): Promise<Uint8Array> {
    const { rows } = await pool.query('select s3_key from assets where id = $1 and deleted_at is null', [id]);
    if (!rows[0]) throw new Error('asset not found');
    return getObject(rows[0].s3_key);
  }

  /**
   * Refuses a reference video (params.videoAssetId) that plays more than 1 s longer than the length stored at upload (assets.duration_ms, read from the
   * MP4 header, which the uploader writes). That length priced the job, and models that bill input seconds charge for the real ones (issue #349).
   * With `maxSec` (Motion Control: its orientation's limit; the video edit: its endpoint's) it also refuses a clip that plays more than `slack` seconds longer than that, whatever its header said, as fal would reject it after billing.
   */
  async function checkReferenceLength(id: string, maxSec?: number, slack = 0.5): Promise<void> {
    const stored: number | null = (await pool.query('select duration_ms from assets where id = $1', [id])).rows[0]?.duration_ms ?? null;
    const dir = await mkdtemp(join(tmpdir(), 'cvs-ref-'));
    try {
      const file = join(dir, 'reference.mp4');
      await writeFile(file, await readAsset(id));
      const seconds = await probeVideoSeconds(file);
      if (!(seconds > 0)) throw new Error('the reference video has no video frames');
      if (stored == null || seconds > stored / 1000 + 1) {
        throw new Error(`the reference video plays ${seconds.toFixed(1)} s, but its file header says ${stored == null ? 'nothing' : `${(stored / 1000).toFixed(1)} s`}`);
      }
      if (maxSec !== undefined && seconds > maxSec + slack) throw new Error(`the reference video plays ${seconds.toFixed(1)} s, but this job takes at most ${maxSec} s`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The model as a job at `thinking` and `quality` sees it: its prices are for those, so the booked cost follows what the jobs API estimated. */
  async function loadImageModel(modelId: string, thinking: string | undefined, quality?: string): Promise<ImageModelConfig> {
    const { rows } = await pool.query('select * from model_configs where id = $1', [modelId]);
    const r = rows[0];
    if (!r || r.kind !== 'image' || r.image_prices == null || r.max_images == null) throw new Error(`model ${modelId} has no image prices or limits`);
    return { id: r.id, provider: r.provider, endpoint: r.endpoint, label: r.label, ratios: r.ratios, maxImages: r.max_images, imagePrices: imagePricesFor(r, thinking, quality), features: r.features };
  }

  /** The status and cancel calls of a job that has a provider id: the model's kind picks the image or the video adapter. Undefined without an adapter. */
  async function adapterFor(row: { provider: string; provider_job_id: string; model: string; kind: string; duration_s: number; params: Record<string, string> }) {
    if (row.kind === 'image') {
      // A seamless pattern's outcome is the worker's own (seamless.ts): it is read back even when its provider is no longer configured.
      const provider = row.provider_job_id.startsWith(SEAMLESS_JOB)
        ? seamless
        : row.provider_job_id.startsWith(AREA_REF_JOB)
          ? areaRef
          : row.provider_job_id.startsWith(PRINT_TRUE_JOB)
            ? printTrue[row.provider]
            : imageProviders[row.provider];
      if (!provider) return undefined;
      const job: ImageProviderJob = { providerJobId: row.provider_job_id, model: await loadImageModel(row.model, row.params.thinking, row.params.quality), resolution: row.params.resolution! };
      return { status: (): Promise<ProviderStatus> => provider.status(job), cancel: () => provider.cancel(job), release: async (): Promise<void> => provider.release?.(job) };
    }
    const provider = providers[row.provider];
    if (!provider) return undefined;
    const job: ProviderJob = { providerJobId: row.provider_job_id, model: await loadModel(row.model, row.params.audio, { videoAssetId: row.params.videoAssetId, durationSec: row.duration_s }) };
    return { status: (): Promise<ProviderStatus> => provider.status(job), cancel: () => provider.cancel(job), release: async (): Promise<void> => undefined };
  }

  // ---- admission and submit (the pg-boss handler) ----

  /** In one short transaction under an advisory lock: queued -> submitting when the user and the app are under their limits. */
  async function admit(jobId: string): Promise<'claimed' | 'wait' | 'gone'> {
    // In the set before the row can read as submitting, so failLostSubmits never takes a job that is only about to be submitted.
    let added = false;
    const claimed = await withTransaction(pool, async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('video-admission'))`);
      const job = (await tx.query('select status, user_id from jobs where id = $1', [jobId])).rows[0];
      if (job?.status !== 'queued') return 'gone';
      const n = (await tx.query(`select (count(*) filter (where user_id = $1))::int as mine, count(*)::int as total from jobs where status in ('submitting', 'running')`, [job.user_id])).rows[0];
      if (n.mine >= o.perUserLimit || n.total >= o.globalLimit) return 'wait';
      added = true;
      submitting.add(jobId);
      const { rowCount } = await tx.query(`update jobs set status = 'submitting', claimed_by = $2 where id = $1 and status = 'queued'`, [jobId, id]);
      return rowCount ? 'claimed' : 'gone';
    }).catch((e) => {
      if (added) submitting.delete(jobId);
      throw e;
    });
    if (added && claimed !== 'claimed') submitting.delete(jobId);
    return claimed;
  }

  /** Calls the provider once (a seamless pattern three times, seamless.ts). A failure before the call, or a 4xx refusal other than 408 or 429, is a clean release; any other failure once the call is made may have started a billed job. */
  async function submit(jobId: string, signal: AbortSignal): Promise<void> {
    submitting.add(jobId);
    try {
      const job = (
        await pool.query(
          'select j.provider, j.feature, j.is_mock, j.model, j.prompt, j.enhance, j.enhanced_prompt, j.aspect, j.duration_s, j.params, j.input_asset_ids, m.kind, m.max_prompt_chars from jobs j join model_configs m on m.id = j.model where j.id = $1',
          [jobId],
        )
      ).rows[0];
      // Enhance once per job (a resubmit reuses the saved brief). Mock models are tests and never spend on it. Any failure keeps the member's prompt.
      if (job.enhance && !job.enhanced_prompt && deps.enhance && !job.is_mock) {
        try {
          const r = await abortable(deps.enhance(job.prompt, job.feature === 'video_edit' ? 'edit' : job.kind === 'image' ? 'image' : 'video', promptLimit(job.max_prompt_chars)), signal);
          await withTransaction(pool, async (tx) => {
            await tx.query('update jobs set enhanced_prompt = $2, enhance_cost_usd = $3 where id = $1', [jobId, r.prompt, r.costUsd]);
            await bookLlm(tx, { enhance: jobId }, r);
          });
          job.enhanced_prompt = r.prompt;
        } catch (e) {
          // Shutting down before the provider call: nothing was submitted, so the estimate is released.
          if (signal.aborted) return void (await release(pool, jobId, 'the worker stopped before submitting'));
          log(`enhance ${jobId}, sending the prompt as written`, e);
        }
      }
      // Only Enhance's brief replaces the prompt: a printed mockup keeps its scene prompt there too, which its retry copies but prepare writes again.
      job.prompt = (job.enhance && job.enhanced_prompt) || job.prompt;
      const prepared = await (async () => {
        // The adapters upload the images themselves (B.2); until then the URL only names the asset.
        const imageUrls = (job.input_asset_ids as string[]).map((a) => `asset://${a}`);
        if (job.kind === 'image') {
          const provider = imageProviders[job.provider];
          if (!provider) throw new Error(`no adapter for provider ${job.provider}`);
          const model = await loadImageModel(job.model, job.params.thinking, job.params.quality);
          // On 'auto' Nano Banana Pro took the garment photo's ratio and reframed the person (Try On bake-off, 2026-10-29), so a job that keeps one
          // input's frame asks for that input's ratio.
          const kept = KEPT_INPUT[job.feature];
          const ratio = kept !== undefined && job.aspect === 'auto' ? await closestRatio(await readAsset(job.input_asset_ids.at(kept)), model.ratios) : job.aspect;
          const request: ImageSubmitRequest = { model, prompt: job.prompt, imageUrls, ratio, resolution: job.params.resolution, quality: job.params.quality, thinking: job.params.thinking, view: job.params.view };
          // A mock job sends one call as any other, so the e2e specs never compose a tile from the mock's file output.
          // An area fix with a third image (the reference) is redrawn on a crop by another fal model (area-ref.ts); fal is the area fix's only provider.
          if (job.feature === 'area_fix' && imageUrls.length === 3 && !job.is_mock) {
            if (!areaRef || job.provider !== 'fal') throw new Error('an area fix with a reference needs the fal adapter');
            // The photo and mask are read and cropped here: a failure is a clean release, as nothing was sent.
            return { send: await areaRef.prepare(request, job.input_asset_ids) };
          }
          // A mockup pack product printed from the design file (no blank photo): the model draws the scene only, and the design is printed in at status (print-true.ts).
          if (job.feature === 'mockup_pack' && imageUrls.length === 1 && Object.hasOwn(PRINT_TRUE_PRODUCTS, job.params.product) && !job.is_mock) {
            const { prompt, send } = await printTrue[job.provider]!.prepare(request, job.input_asset_ids[0], job.params.product);
            // The scene prompt is what the model gets: the job keeps it as its sent prompt, which the Library shows (enhance stays off).
            await pool.query('update jobs set enhanced_prompt = $2 where id = $1', [jobId, prompt]);
            return { send };
          }
          return { send: () => (job.feature === 'seamless_pattern' && !job.is_mock ? seamless.submit(provider, request) : provider.submit(request)) };
        }
        const provider = providers[job.provider];
        if (!provider) throw new Error(`no adapter for provider ${job.provider}`);
        if (job.params.videoAssetId) await checkReferenceLength(job.params.videoAssetId);
        const model = await loadModel(job.model, job.params.audio, { videoAssetId: job.params.videoAssetId, durationSec: job.duration_s });
        // Motion Control's reference is its second input: 'image' orientation takes 10 s, 'video' the model's longest (the half second is the encoder's rounding).
        if (job.feature === 'motion_control') await checkReferenceLength(job.input_asset_ids[1], job.params.orientation === 'image' ? MOTION_IMAGE_MAX_SEC : Math.max(...model.durationsSec));
        // The video edit's clip is its one input: it plays as long as its stored length that priced the job, and no longer than its endpoint takes (fal allows 0.05 s over).
        if (job.feature === 'video_edit') await checkReferenceLength(job.input_asset_ids[0], videoInputs(model.endpoint).videoRefs?.maxSec ?? Math.max(...model.durationsSec), 0.05);
        const request: SubmitRequest = {
          model, prompt: job.prompt, imageUrls, ratio: job.aspect, durationSec: job.duration_s, audio: job.params.audio === 'on',
          ...(job.params.endAssetId && { endImageUrl: `asset://${job.params.endAssetId}` }),
          ...(job.params.audioAssetIds && { audioUrls: (job.params.audioAssetIds as string).split(',').map((a) => `asset://${a}`) }),
          ...(job.params.videoAssetId && { videoUrls: [`asset://${job.params.videoAssetId}`] }),
          ...(job.params.orientation === 'image' && { orientation: 'image' as const }),
          ...(job.feature === 'hook_effect' && { pad: true }),
        };
        return { send: () => provider.submit(request) };
      })().catch(async (e) => {
        await release(pool, jobId, e instanceof Error ? e.message : String(e));
      });
      if (!prepared) return;
      let providerJobId: string;
      try {
        ({ providerJobId } = await abortable(prepared.send(), signal));
      } catch (e) {
        // Shutting down mid-call: the row stays submitting and the next worker turns it into failed_unknown.
        if (signal.aborted) return;
        // Google refused a Vertex image call with 429 after the adapter's retries and bills no refusal, so the job keeps its estimate and goes back to queued
        // for resendQueued to send again; a round that ends past requeue429Ms after the job was created fails it unbilled, as before. A database error is
        // tried again as for saving an id below, since a job left submitting ends failed_unknown and keeps an estimate Google never billed. `fresh` is read
        // once, so a retry after a write that did commit changes nothing.
        if (e instanceof ProviderHttpError && e.status === 429 && job.provider === 'vertex' && job.kind === 'image') {
          let fresh: boolean | undefined;
          for (let n = 0; ; n++) {
            try {
              fresh ??= (await pool.query(`select created_at > now() - ($2::float8 * interval '1 millisecond') as fresh from jobs where id = $1`, [jobId, o.requeue429Ms])).rows[0]?.fresh === true;
              if (!fresh) await release(pool, jobId, e.message);
              else if ((await pool.query(`update jobs set status = 'queued', claimed_by = null where id = $1 and status = 'submitting' and claimed_by = $2`, [jobId, id])).rowCount) {
                log(`vertex 429 on ${jobId}, queued again`, e);
              }
              return;
            } catch (err) {
              const last = n === o.saveIdRetryMs.length;
              log(`vertex 429 on ${jobId}, attempt ${n + 1} to queue it again or fail it${last ? '; giving up: it ends failed_unknown, so release its estimate by hand (Google billed nothing)' : ''}`, err);
              if (last) throw err;
              await new Promise((r) => setTimeout(r, o.saveIdRetryMs[n]));
            }
          }
        }
        // The adapter refused an input before any network call, or the provider refused the request with a 4xx: nothing was submitted, so the
        // estimate is released. A 408 (timeout) or 429 (rate limit) does not say the provider never took it, so those stay failed_unknown.
        if (e instanceof ImageReadError || (e instanceof ProviderHttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429)) {
          await release(pool, jobId, e.message);
          return;
        }
        await pool.query(`update jobs set status = 'failed_unknown', error = $2, finished_at = now() where id = $1 and status = 'submitting'`, [jobId, `submit failed: ${e instanceof Error ? e.message : e}`]);
        return;
      }
      // The id is saved whatever the row says now (even failed_unknown), so the provider's late result can still be billed. The provider has billed
      // the job by now, so a database error is tried again after each of saveIdRetryMs before the row is left to end failed_unknown. Meanwhile the job
      // stays in `submitting`, so failLostSubmits leaves it alone, and the update has no status condition, so a retry is harmless.
      for (let n = 0; ; n++) {
        try {
          await pool.query(
            `update jobs set provider_job_id = $2, status = case when status = 'submitting' then 'running' else status end,
                    started_at = case when status = 'submitting' then now() else started_at end where id = $1`,
            [jobId, providerJobId],
          );
          break;
        } catch (e) {
          const last = n === o.saveIdRetryMs.length;
          log(`saving provider job id ${providerJobId} of job ${jobId}, attempt ${n + 1}${last ? '; giving up: set it by hand to recover the job' : ''}`, e);
          if (last) throw e;
          await new Promise((r) => setTimeout(r, o.saveIdRetryMs[n]));
        }
      }
    } finally {
      submitting.delete(jobId);
    }
  }

  async function handle(job: Job<VideoJobData>): Promise<void> {
    const { jobId } = job.data;
    const signal = AbortSignal.any([job.signal, draining.signal]);
    for (;;) {
      if (signal.aborted) return;
      const admission = await admit(jobId);
      if (admission === 'gone') return; // already handled: a duplicate pg-boss job does nothing
      if (admission === 'claimed') break;
      await sleep(o.admissionSleepMs, signal);
    }
    // stop() began while the job was being claimed: the provider has not been called, so it goes back to queued for the next worker (resendQueued).
    if (draining.signal.aborted) {
      try {
        await pool.query(`update jobs set status = 'queued', claimed_by = null where id = $1 and status = 'submitting' and claimed_by = $2`, [jobId, id]);
      } finally {
        submitting.delete(jobId);
      }
      return;
    }
    // Only a shutdown may cut a submit short: pg-boss's expiry covers the admission wait too, and an aborted submit loses a billed provider job.
    await submit(jobId, stopping.signal);
    // Stay active until the job is final, so pg-boss's own limits cover the time the provider runs it.
    while (!signal.aborted) {
      const status = (await pool.query('select status from jobs where id = $1', [jobId])).rows[0]?.status;
      if (status !== 'submitting' && status !== 'running') return;
      await sleep(o.waitPollMs, signal);
    }
  }

  // ---- reconcile ----

  /**
   * Copies the output into MinIO, checks it is at least 720p (or the row's own resolution when that is lower, as on a 480p draft row), cuts the poster
   * and settles the job. A failure that may pass leaves the job running for the next pass.
   */
  async function deliver(
    job: { id: string; user_id: string; workspace_id: string; provider: string; kind: string; output_resolution?: string | null; params?: Record<string, string>; feature?: string; duration_s?: number },
    outputUrl: string,
    costUsd: number,
    tokens?: number,
    late = false, // a result delivered after the job was given up on (pollUnresolved)
  ): Promise<void> {
    if (job.kind === 'image') return deliverImage(job, outputUrl, costUsd, late);
    const dir = await mkdtemp(join(tmpdir(), 'cvs-deliver-'));
    const outputId = randomUUID();
    const posterId = randomUUID();
    const keys: string[] = [];
    const warnings: string[] = [];
    try {
      let video = join(dir, 'output.mp4');
      await download(outputUrl, video, job.provider);
      // Whichever model made it, the stored clip is 8-bit H.264 (a browser without an HEVC decoder cannot play fal's Seedance 2.5 1080p); the size, length, poster and compress below read that file.
      // A shutdown throws here: the job stays running and the next worker delivers it again (pollRunning). A real failure keeps the clip as it came, with a warning for the Admin.
      video = await ensureH264(video, join(dir, 'h264.mp4'), {
        // Not `stopping`: systemd sends ffmpeg the SIGTERM too, while the drain runs, and that is no reason to store the clip unconverted.
        signal: draining.signal,
        onFail: (e) => {
          warnings.push(`the clip was not converted to H.264 and may not play in every browser: ${e instanceof Error ? e.message : e}`.slice(0, 500));
          log(`h264 conversion ${job.id}`, e);
        },
      });
      const { width, height } = await probeSize(video);
      const seconds = await probeSeconds(video);
      // Motion Control's and the video edit's clip is as long as the member's own video, whose header can understate it, so a clip that came back longer is billed for its own length. A shorter one is not
      // scaled down here: settle() never books less than the estimate, so a lower cost would change nothing (backfill-durations.ts books the difference for the clips already made).
      // shortcut: a late bill (lateBill) is not scaled; measure it if it matters. A reference video's input seconds are checked before submit (checkReferenceLength).
      if ((job.feature === 'motion_control' || job.feature === 'video_edit') && job.duration_s && seconds > job.duration_s + 1) costUsd = (costUsd * Math.ceil(seconds)) / job.duration_s;
      // A tier keeps one pixel area for every ratio, so a shape much wider than 16:9 has a shorter short side (21:9 at 720p is 1470x630); its floor shrinks with it, 3% less for
      // sizes rounded to a multiple of 16 (1456x624). Shapes up to 2:1 keep the exact floor, which is what catches 704 px where 720 was asked.
      const aspect = Math.max(width, height) / Math.min(width, height);
      const wide = aspect > 2 ? Math.sqrt(16 / 9 / aspect) * 0.97 : 1;
      const tier = Math.min(720, Number.parseInt(job.output_resolution ?? '', 10) || 720);
      if (Math.min(width, height) < Math.floor(tier * wide)) {
        await settle(pool, job.id, { status: 'failed', costUsd, billed: true, tokens, error: `the output is ${width}x${height}, below ${tier}p` });
        return;
      }
      // Marketing Studio's end text (params.endText), burned in here rather than asked of the model. The provider already billed the clip, so a failed
      // overlay keeps the clip as it came and leaves a warning in the job's error, which an Admin sees on the History card.
      const endText = job.params?.endText?.replace(/\s+/g, ' ').trim();
      if (endText) {
        const marked = join(dir, 'marked.mp4');
        try {
          await burnEndText(video, marked, endText, (['top', 'middle'] as const).find((p) => p === job.params?.endTextPos) ?? 'bottom');
          video = marked;
        } catch (e) {
          warnings.push(`the end text was not added: ${e instanceof Error ? e.message : e}`.slice(0, 500));
          log(`end text ${job.id}`, e);
        }
      }
      const poster = join(dir, 'poster.jpg');
      await extractPoster(video, poster);
      const [videoBytes, posterBytes] = await Promise.all([readFile(video), readFile(poster)]);
      keys.push(`assets/${outputId}`, `assets/${posterId}`);
      await putObject(keys[0]!, videoBytes, 'video/mp4');
      await putObject(keys[1]!, posterBytes, 'image/jpeg');
      const name = job.id.slice(0, 8);
      await insertAssets(db, [
        { id: outputId, ownerId: job.user_id, workspaceId: job.workspace_id, kind: 'output', s3Key: keys[0]!, filename: `video-${name}.mp4`, mime: 'video/mp4', bytes: videoBytes.length, width, height, durationMs: seconds > 0 ? Math.round(seconds * 1000) : null },
        { id: posterId, ownerId: job.user_id, workspaceId: job.workspace_id, kind: 'output', s3Key: keys[1]!, filename: `poster-${name}.jpg`, mime: 'image/jpeg', bytes: posterBytes.length },
      ]);
      // Before settle, so the warning is there the moment the job reads succeeded (settle leaves error alone).
      if (warnings.length) await pool.query(`update jobs set error = $2 where id = $1 and status = 'running'`, [job.id, warnings.join('; ').slice(0, 1000)]).catch((err) => log(`warning ${job.id}`, err));
      if (await settle(pool, job.id, { status: 'succeeded', costUsd, outputAssetId: outputId, posterAssetId: posterId, tokens })) {
        await queueStoryboardJoin(job.id).catch((err) => log(`storyboard join ${job.id}`, err)); // the clip is delivered either way
        return;
      }
      throw new Error('the job was settled by someone else');
    } catch (e) {
      await pool.query('delete from assets where id = any($1::text[])', [[outputId, posterId]]).catch((err) => log('cleanup', err));
      await Promise.allSettled(keys.map(deleteObject));
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * An image is stored as it came (its type read from its bytes); its poster is a small JPEG preview for tiles, and a failed preview only leaves it without one.
   * A late delivery is not product checked.
   */
  async function deliverImage(job: { id: string; user_id: string; workspace_id: string; provider: string; feature?: string }, outputUrl: string, costUsd: number, late: boolean): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'cvs-deliver-'));
    const outputId = randomUUID();
    const key = `assets/${outputId}`;
    let previewId: string | null = null;
    try {
      const file = join(dir, 'output');
      await download(outputUrl, file, job.provider);
      const bytes = await readFile(file);
      const type = sniffImage(bytes);
      if (!type) {
        await settle(pool, job.id, { status: 'failed', costUsd, billed: true, error: 'the output is not a PNG, JPEG or WebP image' });
        return;
      }
      const { width, height } = await probeSize(file);
      await putObject(key, bytes, type.mime);
      await insertAssets(db, [{ id: outputId, ownerId: job.user_id, workspaceId: job.workspace_id, kind: 'output', s3Key: key, filename: `image-${job.id.slice(0, 8)}.${type.ext}`, mime: type.mime, bytes: bytes.length, width, height }]);
      previewId = await storePreview(db, job.user_id, job.workspace_id, job.id, bytes).catch((err) => (log(`preview ${job.id}`, err), null));
      if (job.feature === 'pose_generator') await scoreFace(job.id, bytes);
      // A late delivery is not checked, and drops a pending check an earlier attempt left (a worker that died between marking and settling).
      const check = late ? (await clearQc(job.id), false) : await markQc(job.id);
      if (await settle(pool, job.id, { status: 'succeeded', costUsd, outputAssetId: outputId, posterAssetId: previewId })) {
        await queueTurntable(job.id).catch((err) => log(`turntable ${job.id}`, err)); // the picture is delivered either way
        if (check) await boss.send(QC_QUEUE, { jobId: job.id }, { singletonKey: job.id }).catch((err) => log(`qc ${job.id}`, err));
        return;
      }
      throw new Error('the job was settled by someone else');
    } catch (e) {
      await pool.query('delete from assets where id = $1', [outputId]).catch((err) => log('cleanup', err));
      await deleteObject(key).catch((err) => log('cleanup', err));
      if (previewId) await dropPreview(pool, previewId).catch((err) => log('cleanup', err));
      await clearQc(job.id);
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * A pose generator result's face likeness to its model photo (the job's first input), written before settle so the card has it the moment the job reads succeeded. Best effort:
   * an error, or a scorer that takes over FACE_SCORE_MS, is logged and leaves face_match null; the job is delivered either way.
   */
  async function scoreFace(jobId: string, result: Buffer): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const modelId = (await pool.query('select input_asset_ids[1] as id from jobs where id = $1', [jobId])).rows[0]?.id as string | undefined;
      if (!modelId) return;
      const score = faceMatch(Buffer.from(await readAsset(modelId)), result);
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no score within ${FACE_SCORE_MS} ms`)), FACE_SCORE_MS)));
      await pool.query(`update jobs set face_match = $2 where id = $1 and status = 'running'`, [jobId, JSON.stringify(await Promise.race([score, late]))]);
    } catch (e) {
      log(`face match ${jobId}`, e);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The options of the product check: the features CVS_QC_FEATURES lists now, and whether mock jobs may be checked (only by the e2e stand-in). */
  const qcOptions = () => ({ features: qcFeatures(), mock: deps.qc === fakeChecker });

  /**
   * Marks a job the product check covers pending before it settles, so the page never reads it succeeded without its check; true when the check is to be sent
   * after settle. Best effort: an error is logged and the job is delivered unchecked.
   */
  async function markQc(jobId: string): Promise<boolean> {
    if (!deps.qc) return false;
    try {
      if (!(await qcTarget(pool, jobId, qcOptions()))) return false;
      await pool.query(`update jobs set qc = jsonb_build_object('status', 'pending', 'pendingAt', now()) where id = $1 and status = 'running' and qc is null`, [jobId]);
      return true;
    } catch (e) {
      log(`qc ${jobId}`, e);
      return false;
    }
  }

  /** Drops the pending check of a job that did not settle succeeded (it lost the settle, or its delivery failed), so no pending outlives it; best effort. */
  async function clearQc(jobId: string): Promise<void> {
    await pool.query(`update jobs set qc = null where id = $1 and status <> 'succeeded' and qc->>'status' = 'pending'`, [jobId]).catch((err) => log(`qc ${jobId}`, err));
  }

  /** A multi-angle job that just completed its Run's 7 horizontal views has the Run's turntable stitched (free); the stored key as singletonKey makes it once. */
  async function queueTurntable(jobId: string): Promise<void> {
    const due = await turntableDue(pool, jobId);
    if (due) await boss.send(TURNTABLE_QUEUE, due, { singletonKey: turntableKey(due.batch, due.inputAssetId) });
  }

  /** A storyboard clip that completed its board has the board's clips joined (free); the board's status makes it once. */
  async function queueStoryboardJoin(jobId: string): Promise<void> {
    const board = await joinDueAfter(pool, jobId);
    if (board) await sendStoryboard({ id: board, step: 'join' });
  }
  const sendStoryboard = (data: StoryboardJobData) => boss.send(STORYBOARD_QUEUE, data, storyboardSendOptions(data));

  async function resendQueued(): Promise<void> {
    const { rows } = await pool.query(`select id, user_id from jobs where status = 'queued' and created_at < now() - ($1::float8 * interval '1 millisecond')`, [o.resendAfterMs]);
    for (const r of rows) {
      const sent = await boss.findJobs<VideoJobData>(VIDEO_QUEUE, { key: r.id });
      if (sent.some((j) => j.state === 'created' || j.state === 'retry' || j.state === 'active')) continue;
      await boss.send(VIDEO_QUEUE, { jobId: r.id }, videoSendOptions(r.user_id, r.id));
    }
  }

  /** A submit nobody is making any more (its worker is gone, or this worker lost it to an error): the provider may have started the job, so it keeps its estimate (failed_unknown). */
  async function failLostSubmits(): Promise<void> {
    // Under the admission lock, and the set is read only once it is held: admit adds a job to the set before its commit, so every row this
    // update can see as submitting from this worker is already in the set, and an admit still running waits for the lock behind the update.
    await withTransaction(pool, async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('video-admission'))`);
      await tx.query(
        `update jobs set status = 'failed_unknown', error = 'the worker stopped while submitting; the provider may have started the job', finished_at = now()
          where status = 'submitting' and provider_job_id is null and not (id = any($1::text[]))
            and (claimed_by = $3
              or not exists (select 1 from worker_heartbeat h where h.worker_id = jobs.claimed_by and h.beat_at > now() - ($2::float8 * interval '1 millisecond')))`,
        [[...submitting], o.heartbeatStaleMs, id],
      );
    });
  }

  async function pollRunning(): Promise<void> {
    const { rows } = await pool.query(
      `select j.id, j.user_id, j.workspace_id, j.provider, j.provider_job_id, j.model, j.feature, j.params, j.duration_s, m.kind, m.output_resolution, (now() - j.started_at > ($1::float8 * interval '1 millisecond')) as expired
         from jobs j join model_configs m on m.id = j.model where j.status = 'running'`,
      [o.runTimeoutMs],
    );
    for (const row of rows) {
      try {
        const adapter = await adapterFor(row);
        // Without an adapter the job can only time out.
        const status: ProviderStatus = adapter ? await adapter.status() : { state: 'running' };
        // The provider's own queue place for the tray (migration 0099), written only when it changes; null once the job runs there.
        if (status.state === 'queued' || status.state === 'running') {
          await pool.query(`update jobs set provider_queue_position = $2 where id = $1 and status = 'running' and provider_queue_position is distinct from $2`, [row.id, status.state === 'queued' ? (status.queuePosition ?? null) : null]);
        }
        // The provider may forget a result (Vertex keeps it) only once the job is closed: a delivery that throws reads it again on the next pass.
        const forget = () => adapter?.release().catch((e) => log(`release ${row.id}`, e));
        if (status.state === 'succeeded') {
          await deliver(row, status.outputUrl, status.costUsd, status.tokens);
          await forget();
        } else if (status.state === 'failed' && (status.rateLimited || status.serverError) && (await requeueUnbilled(row.id, row.provider_job_id, status))) {
          await forget();
        } else if (status.state === 'failed' || status.state === 'canceled') {
          if (await settle(pool, row.id, { status: 'failed', costUsd: status.costUsd, error: status.error, exact: status.exactCost })) await forget();
        } else if (row.expired && (await timeOut(row.id)) && adapter) await adapter.cancel().catch((e) => log(`cancel ${row.id}`, e));
      } catch (e) {
        log(`running job ${row.id}`, e);
        // A delivery or status call that keeps failing must not keep the job running past its limit; lateBill or close24h finalize it from timed_out. Not on a shutdown, though: a delivery cut short by it stays running for the next worker.
        if (row.expired && !draining.signal.aborted) await timeOut(row.id).catch((err) => log(`time out ${row.id}`, err));
      }
    }
  }

  /**
   * A running job the provider ended for quota (a Vertex Omni interaction with RESOURCE_EXHAUSTED) goes back to queued with its estimate for
   * resendQueued to send again, like a Vertex image refused with 429 at submit; past requeue429Ms after it was created it fails unbilled instead.
   * So does one the model's server failed (fal's 5xx result), within requeue5xxMs.
   * False when it was not queued again (too old, or no longer running).
   */
  async function requeueUnbilled(jobId: string, providerJobId: string, failed: { error: string; rateLimited?: boolean }): Promise<boolean> {
    const { rowCount } = await pool.query(
      `update jobs set status = 'queued', provider_job_id = null, started_at = null, claimed_by = null, provider_queue_position = null
        where id = $1 and status = 'running' and created_at > now() - ($2::float8 * interval '1 millisecond')`,
      [jobId, failed.rateLimited ? o.requeue429Ms : o.requeue5xxMs],
    );
    if (rowCount) log(`${failed.rateLimited ? 'vertex 429' : 'server error'} on ${jobId}, queued again (was ${providerJobId})`, failed.error);
    return !!rowCount;
  }

  /**
   * The estimate stays counted until the provider's final state is known. False when the job is no longer running. A late delivery's row keeps the
   * finished_at it was first given up at, so lateDeliveryMs and close24h still count from then.
   */
  async function timeOut(jobId: string): Promise<boolean> {
    const { rowCount } = await pool.query(`update jobs set status = 'timed_out', error = 'timed out', finished_at = coalesce(finished_at, now()) where id = $1 and status = 'running'`, [jobId]);
    return !!rowCount;
  }

  /**
   * Timed-out and lost jobs: a result the provider finished within lateDeliveryMs of the job being given up on is paid for, so it is delivered like any
   * other; any other final state is billed (lateBill); else the job is closed after 24 h.
   */
  async function pollUnresolved(): Promise<void> {
    const { rows } = await pool.query(
      `select j.id, j.user_id, j.workspace_id, j.status, j.error, j.started_at, j.finished_at, j.provider, j.provider_job_id, j.model, j.feature, j.params, j.duration_s, m.kind, m.output_resolution,
              coalesce(j.finished_at > now() - ($1::float8 * interval '1 millisecond'), false) as fresh
         from jobs j join model_configs m on m.id = j.model where j.status in ('timed_out', 'failed_unknown')
          and not exists (select 1 from job_costs c where c.job_id = j.id and c.is_final)`,
      [o.lateDeliveryMs],
    );
    for (const row of rows) {
      try {
        let adapter: Awaited<ReturnType<typeof adapterFor>>;
        let status: ProviderStatus | undefined;
        // Its own try: a status that fails for good (a key removed, an account no longer configured) must not keep close24h from closing the job.
        try {
          adapter = row.provider_job_id ? await adapterFor(row) : undefined;
          status = await adapter?.status();
        } catch (e) {
          log(`status of unresolved job ${row.id}`, e);
        }
        if (adapter && status) {
          if (status.state === 'succeeded' && row.fresh) {
            // Back to running for deliver and settle, keeping finished_at (see timeOut). A lost submit has no started_at: set, so pollRunning can time the row out again if this process dies mid-delivery.
            const revived = await pool.query(`update jobs set status = 'running', error = null, started_at = coalesce(started_at, now()) where id = $1 and status = $2`, [row.id, row.status]);
            if (!revived.rowCount) continue;
            try {
              await deliver(row, status.outputUrl, status.costUsd, status.tokens, true);
            } catch (e) {
              // As it was, for the next pass to try again.
              await pool.query(`update jobs set status = $2, error = $3, started_at = $4 where id = $1 and status = 'running'`, [row.id, row.status, row.error, row.started_at]);
              throw e;
            }
            await adapter.release().catch((e) => log(`release ${row.id}`, e));
            continue;
          }
          if (status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled') {
            if (await lateBill(pool, row.id, status.costUsd, status.state === 'succeeded', status.state === 'succeeded' ? status.tokens : undefined, status.state !== 'succeeded' && status.exactCost === true)) {
              await adapter.release().catch((e) => log(`release ${row.id}`, e));
            }
            continue;
          }
        }
        await close24h(pool, row.id);
      } catch (e) {
        log(`unresolved job ${row.id}`, e);
      }
    }
  }

  // One remake at a time per worker, as the queue's localConcurrency of 1 says: a resumed remake waits for the one running, and a queued one for it.
  let remakeSlot: Promise<unknown> = Promise.resolve();
  const oneRemake = (run: () => Promise<void>): Promise<void> => {
    const next = remakeSlot.then(run);
    remakeSlot = next.catch(() => undefined);
    return next;
  };
  // A remake whose worker stopped is resumed from its saved fal request ids (never submitted again); closing it is the last resort.
  const closeRemakes = async () => {
    if (!reaRemakeEnabled()) return;
    for (const t of await takeOverRemakes(pool, id, o.heartbeatStaleMs)) void oneRemake(() => runRemake(pool, t.id, { workerId: id }, t.resume)).catch((e) => log(`resume remake ${t.id}`, e));
    await closeStaleRemakes(pool, undefined, o.heartbeatStaleMs);
  };
  // An analysis whose worker stopped would stay running for good; swept even with the flag off, for the rows an earlier worker left.
  const closeAnalyses = async () => void (await closeStaleAnalyses(pool));
  const closeBoards = () => closeStoryboards(pool, (board) => sendStoryboard({ id: board, step: 'join' }));

  let reconciling: Promise<void> | undefined;
  const reconcile = () =>
    (reconciling ??= (async () => {
      for (const [what, step] of [['resend queued jobs', resendQueued], ['fail lost submits', failLostSubmits], ['poll running jobs', pollRunning], ['poll unresolved jobs', pollUnresolved], ['resume or close stale remakes', closeRemakes], ['close stale analyses', closeAnalyses], ['close or re-drive stale storyboards', closeBoards]] as const) {
        await step().catch((e) => log(what, e));
      }
    })().finally(() => {
      reconciling = undefined;
    }));

  const beat = () =>
    pool.query(`insert into worker_heartbeat (worker_id) values ($1) on conflict (worker_id) do update set beat_at = now()`, [id]).catch((e) => log('heartbeat', e));

  await boss.start();
  await boss.createQueue(VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS);
  // pg-boss sends the purge once per tick however many workers run.
  await boss.createQueue(PURGE_QUEUE);
  await boss.schedule(PURGE_QUEUE, PURGE_CRON, null, { tz: 'Asia/Ho_Chi_Minh' });
  await boss.work(PURGE_QUEUE, async () => {
    await purgeDeletedClips(pool, deleteObject, log);
    await purgeAgentConfirms(pool);
  });
  await boss.createQueue(SUGGEST_QUEUE, SUGGEST_QUEUE_OPTIONS);
  // Four at a time, so one slow scene pick on a large video does not hold up the quick text suggestions queued behind it.
  await boss.work<SuggestJobData>(SUGGEST_QUEUE, { localConcurrency: 4, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
    await Promise.all(jobs.map((job) => runSuggestion(pool, deps.suggest, job.data.runId, undefined, undefined, job.signal).catch((e) => log(`suggestion ${job.data.runId}`, e))));
  });
  // Compress & download: two ffmpeg encodes at a time per worker (and within the shared ffmpeg slots); a failure is left to pg-boss to record, which the web reads as failed.
  await boss.createQueue(COMPRESS_QUEUE, COMPRESS_QUEUE_OPTIONS);
  await boss.work<CompressJobData>(COMPRESS_QUEUE, { localConcurrency: 2, pollingIntervalSeconds: o.pollingIntervalSeconds }, async ([job]) => {
    await compressVideoAsset(pool, job!.data.assetId, job!.signal).catch((e) => {
      log(`compress ${job!.data.assetId}`, e);
      throw e;
    });
  });
  // Reframe & download, the same way: two at a time per worker within the shared ffmpeg slots, a failure left to pg-boss.
  await boss.createQueue(REFRAME_QUEUE, REFRAME_QUEUE_OPTIONS);
  // One at a time: with Compress's two, that is three full-size encodes beside the video jobs' own ffmpeg work on a shared host.
  await boss.work<ReframeJobData>(REFRAME_QUEUE, { localConcurrency: 1, pollingIntervalSeconds: o.pollingIntervalSeconds }, async ([job]) => {
    await reframeVideoAsset(pool, job!.data, job!.signal).catch((e) => {
      log(`reframe ${job!.data.assetId} ${job!.data.ratio} ${job!.data.fill}`, e);
      throw e;
    });
  });
  // The 360 turntable of a multi-angle Run, the same way: one at a time per worker within the shared ffmpeg slots, a failure left to pg-boss.
  await boss.createQueue(TURNTABLE_QUEUE, TURNTABLE_QUEUE_OPTIONS);
  await boss.work<TurntableJobData>(TURNTABLE_QUEUE, { localConcurrency: 1, pollingIntervalSeconds: o.pollingIntervalSeconds }, async ([job]) => {
    await stitchTurntable(pool, job!.data, job!.signal).catch((e) => {
      log(`turntable ${job!.data.batch}`, e);
      throw e;
    });
  });
  // The product check: four calls at a time; a failure is logged and written as the job's qc error, never retried.
  await boss.createQueue(QC_QUEUE, QC_QUEUE_OPTIONS);
  await boss.work<QcJobData>(QC_QUEUE, { localConcurrency: 4, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
    await Promise.all(jobs.map((job) => runQc(pool, deps.qc, job.data.jobId, qcOptions()).catch((e) => log(`qc ${job.data.jobId}`, e))));
  });
  // Storyboard scene writes and clip joins: four at a time, the joins' ffmpeg within the shared slots; a failure is written on the board, never retried.
  await boss.createQueue(STORYBOARD_QUEUE, STORYBOARD_QUEUE_OPTIONS);
  await boss.work<StoryboardJobData>(STORYBOARD_QUEUE, { localConcurrency: 4, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
    await Promise.all(
      jobs.map((job) =>
        (job.data.step === 'write' ? runStoryboardWrite(pool, deps.storyboard, job.data.id) : runStoryboardJoin(pool, job.data.id, job.signal)).catch((e) => log(`storyboard ${job.data.step} ${job.data.id}`, e)),
      ),
    );
  });
  // Reference-video analysis runs only where the rea-video binary is installed and the flag is set; off by default.
  if (reaAnalyzeEnabled()) {
    await boss.createQueue(ANALYZE_QUEUE, ANALYZE_QUEUE_OPTIONS);
    await boss.work<AnalyzeJobData>(ANALYZE_QUEUE, { localConcurrency: 1, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
      await Promise.all(jobs.map((job) => runReaAnalyze(pool, job.data.analysisId, {}, job.signal).catch((e) => log(`analyze ${job.data.analysisId}`, e))));
    });
  }
  // Smart Remake makes paid fal calls; off by default, and one remake at a time per worker.
  if (reaRemakeEnabled()) {
    await boss.createQueue(REMAKE_QUEUE, REMAKE_QUEUE_OPTIONS);
    await boss.work<RemakeJobData>(REMAKE_QUEUE, { localConcurrency: 1, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
      await Promise.all(jobs.map((job) => oneRemake(() => runRemake(pool, job.data.remakeId, { workerId: id })).catch((e) => log(`remake ${job.data.remakeId}`, e))));
    });
  }
  await beat();
  await boss.work<VideoJobData>(VIDEO_QUEUE, { localConcurrency: 5, groupConcurrency: 2, pollingIntervalSeconds: o.pollingIntervalSeconds }, async (jobs) => {
    await Promise.all(jobs.map((job) => handle(job).catch((e) => log(`job ${job.data.jobId}`, e))));
  });

  const heartbeat = setInterval(beat, o.heartbeatEveryMs);
  let reconcileTimer: NodeJS.Timeout | undefined;
  const loop = async () => {
    await reconcile();
    if (!draining.signal.aborted) reconcileTimer = setTimeout(loop, o.reconcileEveryMs);
  };
  reconcileTimer = setTimeout(loop, 0);

  return {
    id,
    reconcile,
    async stop() {
      draining.abort();
      clearTimeout(reconcileTimer);
      // The heartbeat goes on meanwhile, so no other worker takes these submits for lost.
      const deadline = Date.now() + o.drainMs;
      while (submitting.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      // A seamless pattern's submit, up to three Vertex calls, is the likeliest to be cut here.
      if (submitting.size > 0) console.error(`worker: stopping with ${submitting.size} submit(s) still in flight after ${o.drainMs} ms; they end as failed_unknown`);
      stopping.abort();
      clearInterval(heartbeat);
      await reconciling;
      await boss.stop({ graceful: true, timeout: 5_000 });
    },
  };
}
