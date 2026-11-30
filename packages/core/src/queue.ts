// The pg-boss queue shared by the web app (which enqueues) and the worker (which consumes and re-sends).
export const VIDEO_QUEUE = 'video';

/** pg-boss never retries a video job: a retry could bill the provider twice. */
export const VIDEO_QUEUE_OPTIONS = { retryLimit: 0, expireInSeconds: 900 } as const;

/** The daily sweep that purges clips soft-deleted more than 30 days ago (cron in Asia/Ho_Chi_Minh time). */
export const PURGE_QUEUE = 'purge';
export const PURGE_CRON = '0 3 * * *';

/** Suggestions (suggest.ts): a few LLM calls per run, never retried. pg-boss's own expiry only marks the job; the handler still writes the run. */
export const SUGGEST_QUEUE = 'suggest';
export const SUGGEST_QUEUE_OPTIONS = { retryLimit: 0, expireInSeconds: 60 } as const;
/** How long a page waits for a suggestion run before it is marked failed: a short option takes a second call after the first (about 35 s at worst, 2026-11-04). */
export const SUGGEST_EXPIRY_SECONDS = 90;

/** Reference-video analysis (rea-video decompose): one decompose plus a few VLM calls per run, never retried. A long expiry covers the ffmpeg frame work and the per-shot VLM calls. */
export const ANALYZE_QUEUE = 'analyze';
export const ANALYZE_QUEUE_OPTIONS = { retryLimit: 0, expireInSeconds: 1800 } as const;

export interface AnalyzeJobData {
  analysisId: string;
}

/**
 * Smart Remake (apps/worker/src/remake.ts): two paid fal calls per chosen shot, never retried, since a retry would bill the shots again. The expiry
 * covers the longest remake (6 shots x 2 calls x the 10-minute call deadline, plus the frame and join work), so pg-boss never frees the worker's
 * one remake slot while that remake still runs.
 */
export const REMAKE_QUEUE = 'remake';
export const REMAKE_QUEUE_OPTIONS = { retryLimit: 0, expireInSeconds: 7800 } as const;

/**
 * Compress & download on a video: one ffmpeg re-encode on the worker, never retried. The `exclusive` policy keeps one queued or active job per singletonKey
 * (the asset id), so a double click or two members never run two compressions of one asset. No provider is called.
 */
export const COMPRESS_QUEUE = 'compress';
export const COMPRESS_QUEUE_OPTIONS = { policy: 'exclusive', retryLimit: 0, expireInSeconds: 600 } as const;

/** The most a video may weigh to be compressed (provider outputs are tens of MB); the encode and the copy in memory stay bounded by it. */
export const COMPRESS_MAX_BYTES = 200 * 1024 * 1024;

export interface CompressJobData {
  assetId: string;
}

/** Where the compressed copy of a video asset is kept (the web streams it, the worker writes it and the purge removes it with the asset). */
export const compressedKey = (assetId: string) => `compressed/${assetId}.mp4`;

/**
 * Reframe & download on a video: the clip fitted into a 9:16, 4:5 or 1:1 frame over a blurred copy of itself or black, its sound brought to a social loudness.
 * One ffmpeg re-encode on the worker like Compress, under the same policy and size cap (COMPRESS_MAX_BYTES), one job per asset, shape and fill. No provider is called.
 */
export const REFRAME_QUEUE = 'reframe';
export const REFRAME_QUEUE_OPTIONS = COMPRESS_QUEUE_OPTIONS;
export const REFRAME_RATIOS = ['9:16', '4:5', '1:1'] as const;
export const REFRAME_FILLS = ['blur', 'black'] as const;
export type ReframeRatio = (typeof REFRAME_RATIOS)[number];
export type ReframeFill = (typeof REFRAME_FILLS)[number];

export interface ReframeJobData {
  assetId: string;
  ratio: ReframeRatio;
  fill: ReframeFill;
}

/** The shape and fill a request names, or undefined unless both are allowed values (they become part of a storage key). */
export function reframeOf(ratio: string | null, fill: string | null): { ratio: ReframeRatio; fill: ReframeFill } | undefined {
  if (!REFRAME_RATIOS.includes(ratio as ReframeRatio) || !REFRAME_FILLS.includes(fill as ReframeFill)) return undefined;
  return { ratio: ratio as ReframeRatio, fill: fill as ReframeFill };
}

/** Where one reframed copy of a video asset is kept (also the job's singletonKey); every one of them goes with the asset (reframedKeys). */
export const reframedKey = (assetId: string, ratio: ReframeRatio, fill: ReframeFill) => `reframed/${assetId}-${ratio.replace(':', 'x')}-${fill}.mp4`;
export const reframedKeys = (assetId: string) => REFRAME_RATIOS.flatMap((r) => REFRAME_FILLS.map((f) => reframedKey(assetId, r, f)));

/**
 * The 360 turntable of a multi-angle Run (apps/worker/src/turntable.ts): the photo and its 7 horizontal views stitched into one looping MP4, one ffmpeg encode on the worker, never
 * retried, free. The `exclusive` policy and the stored key as singletonKey keep one queued or active job per Run and photo. No provider is called.
 */
export const TURNTABLE_QUEUE = 'turntable';
export const TURNTABLE_QUEUE_OPTIONS = COMPRESS_QUEUE_OPTIONS;

/** The Run (`params.batch`) and the photo (the jobs' first input) a turntable is made of, for this user and workspace. */
export interface TurntableJobData {
  batch: string;
  inputAssetId: string;
  userId: string;
  workspaceId: string;
}

/** Where a Run's turntable is kept (also the job's singletonKey): the web streams it, the worker writes it and the purge removes it with the Run's horizontal view jobs. */
export const turntableKey = (batch: string, inputAssetId: string) => `turntables/${batch}-${inputAssetId}.mp4`;

/**
 * The product check of an image result (apps/worker/src/qc.ts): one vision LLM call after the job settled, never retried, since a retry would bill the call again. The
 * `exclusive` policy and the job id as singletonKey keep one queued or active check per job; the expiry covers the call's 45 s deadline and the image reads.
 */
export const QC_QUEUE = 'qc';
export const QC_QUEUE_OPTIONS = { policy: 'exclusive', retryLimit: 0, expireInSeconds: 90 } as const;

export interface QcJobData {
  jobId: string;
}

/**
 * The storyboard app's background steps (apps/worker/src/storyboard.ts): `write` asks the LLM for the scenes, `join` joins the board's clips. Each step is guarded
 * by the board's status, so a repeat does nothing; `exclusive` with `storyboard-<step>:<id>` as singletonKey keeps one queued or active per board, and the
 * reconcile loop (closeStoryboards) sends a lost join again once. The expiry covers a join's ffmpeg timeout (COMPRESS_TIMEOUT_MS) and its downloads.
 */
export const STORYBOARD_QUEUE = 'storyboard';
export const STORYBOARD_QUEUE_OPTIONS = { policy: 'exclusive', retryLimit: 0, expireInSeconds: 600 } as const;

export interface StoryboardJobData {
  id: string;
  step: 'write' | 'join';
}

/** One send per board and step. */
export const storyboardSendOptions = (data: StoryboardJobData) => ({ singletonKey: `storyboard-${data.step}:${data.id}` });

export interface RemakeJobData {
  remakeId: string;
}

export interface SuggestJobData {
  runId: string;
}

export interface VideoJobData {
  jobId: string;
}

/** One send per job (singletonKey) and one concurrency group per user. */
export const videoSendOptions = (userId: string, jobId: string) => ({ singletonKey: jobId, group: { id: userId } });
