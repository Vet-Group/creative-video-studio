import type { ImageModelConfig, ModelConfig, Ratio } from '../models';

export interface SubmitRequest {
  model: ModelConfig;
  prompt: string;
  /** The first image is the main product. */
  imageUrls: string[];
  /** 'auto' only for Motion Control, whose output follows its reference video. */
  ratio: Ratio | 'auto';
  durationSec: number;
  /** Native audio on; only the endpoints of AUDIO_USD_PER_SECOND read it, those of ALWAYS_AUDIO make sound regardless, and the others stay silent. */
  audio?: boolean;
  /** The image the clip ends on, on a model that takes one (fal's VIDEO_BODIES `end`). */
  endImageUrl?: string;
  /** Reference audio clips (MP3 or WAV), on a model that takes them (fal's VIDEO_BODIES `audio`). */
  audioUrls?: string[];
  /** The reference video (MP4 or MOV, one clip), on a model that takes one (fal's VIDEO_BODIES `video`). */
  videoUrls?: string[];
  /** Motion Control only: whose orientation the character keeps. 'video' (default) allows a 30 s reference, 'image' 10 s. */
  orientation?: 'video' | 'image';
  /** Hook effects: the first and end frames are padded to `ratio` (the original is centred, never cut) instead of centre-cropped. */
  pad?: boolean;
}

/** fal's queue URLs include the model endpoint, so polling needs the model as well as the id. */
export interface ProviderJob {
  providerJobId: string;
  model: ModelConfig;
}

export type CostSource = 'reported' | 'estimate';

export type ProviderStatus =
  /** `queuePosition`: while the provider still queues the job, how many of its requests are ahead (fal's queue_position, 0 = next), when it says. */
  | { state: 'queued' | 'running'; queuePosition?: number }
  /** `tokens`: the tokens the provider billed, when it reports them (BytePlus Seedance); it feeds the resource pack balance. */
  | { state: 'succeeded'; outputUrl: string; costUsd: number; costSource: CostSource; tokens?: number }
  /**
   * `rateLimited`: the provider ended the job for quota (Vertex RESOURCE_EXHAUSTED) and bills nothing, so the worker may send it again. `serverError`: the model's server failed (a fal 5xx result),
   * also unbilled and sent again. `exactCost`: the cost is the exact sum of
   * the calls billed (a seamless pattern that stopped part-way), booked as it is rather than raised to the estimate.
   */
  | { state: 'failed' | 'canceled'; error: string; costUsd: number; costSource: CostSource; rateLimited?: boolean; serverError?: boolean; exactCost?: boolean };

export interface VideoProvider {
  submit(req: SubmitRequest): Promise<{ providerJobId: string }>;
  status(job: ProviderJob): Promise<ProviderStatus>;
  // fal cannot cancel a running job, so its adapter returns { supported: false }.
  cancel(job: ProviderJob): Promise<{ supported: boolean }>;
}

export interface ImageSubmitRequest {
  model: ImageModelConfig;
  prompt: string;
  /** The first image is the main one; Try On sends the person first, then the garment. */
  imageUrls: string[];
  /** One of the model's ratios, or 'auto'. */
  ratio: string;
  /** A key of the model's imagePrices. */
  resolution: string;
  /** Only GPT Image reads it ('auto', 'low', 'medium' or 'high'); the price is estimated at 'high', which is also the default. */
  quality?: string;
  /** One of the model's thinking levels (lowercase, as fal takes them); absent leaves the provider's default. The worker prices the model at this level (imagePricesFor). */
  thinking?: string;
  /** The multi-angle app only: the id of one of PRODUCT_VIEWS, the camera the image is turned to. */
  view?: string;
}

/** Image prices depend on the resolution, so polling needs it as well as the id. */
export interface ImageProviderJob {
  providerJobId: string;
  model: ImageModelConfig;
  resolution: string;
}

/** Like VideoProvider; a succeeded status carries the cost of the one image. */
export interface ImageProvider {
  submit(req: ImageSubmitRequest): Promise<{ providerJobId: string }>;
  status(job: ImageProviderJob): Promise<ProviderStatus>;
  cancel(job: ImageProviderJob): Promise<{ supported: boolean }>;
  /** The worker has closed the job (delivered, settled or billed late): a provider that keeps the result itself (Vertex) may now forget it. Until then status answers the same. */
  release?(job: ImageProviderJob): Promise<void>;
}
