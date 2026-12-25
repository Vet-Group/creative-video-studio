export type Ratio = '9:16' | '1:1' | '16:9';

export interface ModelConfig {
  id: string;
  provider: 'fal' | 'vertex' | 'byteplus' | 'mock';
  /** The provider's model path. */
  endpoint: string;
  label: string;
  ratios: Ratio[];
  durationsSec: number[];
  maxImages: number;
  /** For example '1080p'; null while unknown, which keeps the model from being enabled. */
  outputResolution: string | null;
  usdPerSecond: number;
  /** The response field that carries the billed amount; null when the API returns none. */
  billedAmountField: string | null;
  /** Where each fact above was read: field name to source URL and read date. */
  sources: Record<string, { url: string; readAt: string }>;
  /** Cheapest valid settings for every paid test clip (the plan's Credit thrift rule). */
  thrift?: { durationSec: number; resolution: string | null };
}

/** An image model: priced per image and resolution, with no durations. `ratios` may include 'auto' (follow the input). */
export interface ImageModelConfig {
  id: string;
  provider: 'fal' | 'vertex' | 'byteplus' | 'mock';
  endpoint: string;
  label: string;
  ratios: string[];
  maxImages: number;
  /** Resolution label to USD per image, for example { '1K': '0.15' }. */
  imagePrices: Record<string, string>;
  /** The job features that may use this model. */
  features: string[];
}

/** No prompt longer than this is sent, whatever a model takes: past it the extra words rarely change the result, and a typo cannot send a novel. */
export const PROMPT_CEILING = 5000;
/** Motion Control with the character keeping the orientation of its image (`params.orientation` 'image') takes a reference video of at most this many seconds; 'video' takes the model's own 30. */
export const MOTION_IMAGE_MAX_SEC = 10;
/** A model's prompt limit as the app applies it: its own `max_prompt_chars` under the ceiling. */
export const promptLimit = (maxPromptChars: number): number => Math.min(maxPromptChars, PROMPT_CEILING);

/** The fal text-to-image endpoint of each image edit endpoint (their schemas and prices, read 2026-10-29: the same price per image or less); a job with no input image goes there. */
export const FAL_TEXT_ENDPOINTS: Record<string, string> = {
  'fal-ai/nano-banana-pro/edit': 'fal-ai/nano-banana-pro',
  'google/nano-banana-2.1/edit': 'google/nano-banana-2.1',
  'google/nano-banana-3/edit': 'google/nano-banana-3',
  'fal-ai/nano-banana-2/edit': 'fal-ai/nano-banana-2',
  'fal-ai/nano-banana/edit': 'fal-ai/nano-banana',
  'openai/gpt-image-2/edit': 'openai/gpt-image-2',
  'bytedance/seedream/v5/pro/edit': 'bytedance/seedream/v5/pro/text-to-image',
  'bytedance/seedream/v5.5/edit': 'bytedance/seedream/v5.5/text-to-image',
};

/** Whether an image model makes a picture from words alone, as Fash's text-to-image examples do: a fal edit endpoint with a text twin, a Gemini model on Vertex (generateContent takes text only), or a mock. */
export const textToImage = (m: { provider: string; endpoint: string }): boolean =>
  m.provider === 'mock' || m.provider === 'byteplus' || (m.provider === 'vertex' ? m.endpoint.startsWith('gemini-') : Object.hasOwn(FAL_TEXT_ENDPOINTS, m.endpoint));

/**
 * USD per input image after the first, by endpoint: Seedream 5.0 Pro on BytePlus (https://docs.byteplus.com/en/docs/modelark/model-pricing, read 2026-11-03);
 * Flash input images are free. Seedream 5.5 Edit bills $0.012 for every input image, the first included (https://fal.ai/models/bytedance/seedream/v5.5/edit, read 2026-11-26), so its row stores the price with one input image ($0.03 + $0.012 at 1K, $0.0525 + $0.012 at 2K) and the rest are charged here. Seedream 5.0 Pro Edit on fal bills $0.0045 for every input image after the first (https://fal.ai/models/bytedance/seedream/v5/pro/edit, read 2026-12-24). Nano Banana 2.1 bills 1,120 input tokens an image, at $1.764 per million on fal (https://fal.ai/models/google/nano-banana-2.1/edit)
 * and $1.50 on Vertex (https://cloud.google.com/vertex-ai/generative-ai/pricing), both read 2026-11-20, and Nano Banana 3 the same (read 2026-12-24): small for one garment, a quarter more for Try On's 14.
 * GPT Image 2.5 bills a reference image about $0.008 up to 1024x1024 and $0.012 at 3840x2160 (https://fal.ai/models/openai/gpt-image-2.5/flare/edit, read 2026-12-24); the app does not know the size here, so it takes the higher.
 */
export const EXTRA_INPUT_IMAGE_USD: Record<string, number> = { 'dola-seedream-5-0-pro-260628': 0.003, 'bytedance/seedream/v5/pro/edit': 0.0045, 'bytedance/seedream/v5.5/edit': 0.012, 'google/nano-banana-2.1/edit': 0.00198, 'gemini-nano-banana-2.1': 0.00168, 'google/nano-banana-3/edit': 0.00198, 'gemini-nano-banana-3': 0.00168, 'openai/gpt-image-2.5/flare/edit': 0.012, 'openai/gpt-image-2.5/sunburst/edit': 0.012 };

/** Models their provider has retired, switched off by migration 0146 (its notes hold the sources): Admin Settings refuses to switch one on again. Add an id here with the migration that switches it off. */
export const RETIRED_MODELS = ['seedance-1.5-pro', 'seedance-1.0-pro', 'product-recontext-vertex'];

/** What `images` input images add to an image job's price on this endpoint. */
export const extraInputUsd = (endpoint: string, images: number): number => (Object.hasOwn(EXTRA_INPUT_IMAGE_USD, endpoint) ? extraImagesUsd(EXTRA_INPUT_IMAGE_USD[endpoint]!, images) : 0);

/** The same from the endpoint's price per image after the first, as the image pages have it (/api/image-models `extraImageUsd`). */
export const extraImagesUsd = (usdPerImage: number, images: number): number => Number((usdPerImage * Math.max(0, images - 1)).toFixed(4));

/** The images one job of `feature` is priced at: the seamless pattern at two (owner's choice, 2026-11-30), the calls of a job without a motif photo; one with a photo makes one (apps/worker/src/seamless.ts). */
export const callsPerJob = (feature: string): number => (feature === 'seamless_pattern' ? 2 : 1);

/** The resolutions a seamless pattern is made at: at 4K each of the several RGB pictures a job holds at once is 50 MB, and five jobs may run together. */
export const SEAMLESS_RESOLUTIONS = ['1K', '2K'];

/**
 * GPT Image 2.5's prices at the qualities a job can name besides 'high', the default, whose price the row carries: the square 1K picture, the largest, with one reference image ($0.012) and a prompt
 * ($0.0003) (https://fal.ai/models/openai/gpt-image-2.5/flare/edit, read 2026-12-24; sunburst has the same table). At 'auto' the model picks, and fal says the cost can reach the "max" column.
 */
const GPT_25_QUALITY = { low: { '1K': '0.0182' }, medium: { '1K': '0.0255' }, auto: { '1K': '0.2231' } };
export const QUALITY_PRICES: Record<string, Record<string, Record<string, string>>> = { 'openai/gpt-image-2.5/flare/edit': GPT_25_QUALITY, 'openai/gpt-image-2.5/sunburst/edit': GPT_25_QUALITY };

/** An image model row's prices (resolution to USD) at a thinking level: its `thinking_prices` for the level, or for the default (first) level when the job names none; else `image_prices`. A `quality` with its own price on the endpoint comes first. */
export function imagePricesFor(
  m: { endpoint?: string; image_prices: Record<string, string>; thinking_levels: string[]; thinking_prices: Record<string, Record<string, string>> | null },
  thinking?: string,
  quality?: string,
): Record<string, string> {
  const byQuality = QUALITY_PRICES[m.endpoint ?? ''];
  if (quality !== undefined && byQuality && Object.hasOwn(byQuality, quality)) return byQuality[quality]!;
  const level = thinking ?? m.thinking_levels[0];
  // Own keys only: `in` would also accept "constructor" and friends.
  return level !== undefined && m.thinking_prices && Object.hasOwn(m.thinking_prices, level) ? m.thinking_prices[level]! : m.image_prices;
}

/** Try On's rule for a person photo cropped tighter than the garment needs: a chest-up portrait came back with a big head on a short body (Lingerie, 2026-11-24). */
export const NATURAL_PROPORTIONS = "Keep the person's natural body proportions: if the photo is cropped too tightly to show the whole garment, widen the shot to show more of the body rather than enlarging the head or shortening the torso or legs.";

/**
 * The prompt of an app that has no prompt field of its own (or only an optional one), stored with the job and sent when the Run names none.
 * The two swaps send the new person as the first image and the photo to change as the second. For Background Changer it stands for "the second image is the new background".
 */
export const FEATURE_PROMPTS: Record<string, string> = {
  try_on: `Dress the person in the first image in the garment from the other image(s). Keep the person, face, pose, body and background unchanged. ${NATURAL_PROPORTIONS} Do not add any text, logos or watermarks.`,
  character_swap: 'replace the whole person in the second image with the person from the first image, keep the background',
  model_swap: 'replace the person in the second image with the model from the first image, keep the clothing, pose and background exactly',
  background_changer: 'Replace the background with the one in the reference image.',
  reframe: 'Extend the image to the new aspect ratio.',
  image_upscale: 'Upscale the image.',
  face_swap: 'Swap the face from the first image onto the person in the second image.',
  background_remover: 'Remove the background.',
  jewelry_try_on: 'Put the jewelry from every image but the last on the person in the last image, each piece where it is worn and at a realistic scale. Keep its design, metal colour and stones exactly, and match its reflections and shadows to the light of the photo. Keep the person, face, pose, clothing and background exactly unchanged. Do not add any text, logos or watermarks.',
  lingerie_try_on: 'Dress the person in the last image in the lingerie pieces from every image but the last, each piece worn as intended and fitted to the body. Keep the fabric details (lace, mesh, satin, straps, seams) and the colours exactly. Keep the face, body shape, pose, skin tone and background. Keep natural adult proportions: if the photo is cropped above the hips, widen the shot to show the body down to mid-thigh rather than enlarging the head or shortening the torso. Do not add any text, logos or watermarks',
  multi_angle: "Keep the product exactly as it is: its shape, print, colours and details. Infer the sides the photo does not show from the product's construction, with seams, closures and back details consistent with the front. Do not add any text, logos or watermarks.",
  // The photo to fix first, then the design file. No full stop at the end: the member's note follows it (APPEND_TO_INSTRUCTION), as on Lingerie Try-On.
  print_fix:
    "Replace only the printed graphic on the garment or product in the first image with the design from the second image. Match the original print's placement, size and perspective, following the curves, fabric folds and wrinkles, with the same lighting, shading and print texture, so it looks really printed on the material. " +
    'Use the design exactly as it is: the same colors, text and spelling, layout and proportions, not redrawn, cropped, mirrored or added to. Spell every word exactly as in the design. Print only its artwork: a transparent or plain white background around the design is not part of the print. ' +
    "Keep everything else in the first image exactly unchanged: the person, face, hair, body and pose, the garment's color and cut, the background, the framing and the aspect ratio. Do not add any other text, logos or watermarks",
  // The seamless pattern's pattern call (apps/worker/src/seamless.ts makes the tile repeat). An optional motif photo and/or a description, at least one; no full stop at the end: the
  // member's description follows it (APPEND_TO_INSTRUCTION). The style words are the 2026-11-28 Vertex probe's, which tiled well. It does not ask for a seamless or repeating pattern
  // (the worker makes the tile repeat): with those words, and with a one-repeat sentence (#746), description-only 1K pictures on prod (2026-11-29) were one 512 px arrangement drawn
  // 2 x 2 (92-95% of untouched pixel pairs equal at a half shift), which prints as a repeat half the size. Dropping "even density, small to medium motifs" (#748) did not stop that
  // and turned a photo's tile into a stiff grid of large motifs, so those words stay.
  seamless_pattern:
    'An all-over print design filling the whole square, drawn from the motif in the photo when a photo is given and from the description after this instruction when one is given. ' +
    'Flat vector-like illustration, crisp edges, even density, small to medium motifs, no text, no border, no frame, the motifs fill the whole square edge to edge',
};

/**
 * The views of the multi-angle app (feature `multi_angle`), in the app's order: the id a job keeps in `params.view` and the camera fal's Qwen multiple-angles endpoint takes
 * (schema read 2026-11-18: horizontal_angle 0 front, 90 right side, 180 back, 270 left side; vertical_angle 0 eye level, 60 high angle). Each view is its own job;
 * the app's labels are VIEW_LABELS in apps/web/src/lib/apps.ts.
 */
export const PRODUCT_VIEWS = [
  { id: 'back', horizontal: 180, vertical: 0 },
  { id: 'left', horizontal: 270, vertical: 0 },
  { id: 'right', horizontal: 90, vertical: 0 },
  { id: 'three-quarter-left', horizontal: 315, vertical: 0 },
  { id: 'three-quarter-right', horizontal: 45, vertical: 0 },
  { id: 'back-three-quarter-right', horizontal: 135, vertical: 0 },
  { id: 'back-three-quarter-left', horizontal: 225, vertical: 0 },
  { id: 'top', horizontal: 0, vertical: 60 },
] as const;

const FAL_KLING_PAGE = 'https://fal.ai/models/fal-ai/kling-video/o3/pro/reference-to-video';
const FAL_KLING_SCHEMA = 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-video/o3/pro/reference-to-video';
const READ_AT = '2026-10-23';

// Migration 0013 (M.6) copies these facts into the seeded model_configs rows; packages/db/src/schema.test.ts keeps the two in step.
/**
 * The bake-off model the tests and scripts still run against. `ratios`, `durationsSec` and `maxImages` are the app's subset of what the provider
 * accepts (see `sources`); Kling offers all of fal's, as the reference site does (migration 0022). The other candidate, Seedance 2.5 on Replicate,
 * was removed with Replicate (migration 0072); its result stays in docs/BAKEOFF.md.
 */
export const BAKEOFF_MODELS: ModelConfig[] = [
  {
    id: 'kling-o3-pro',
    provider: 'fal',
    endpoint: 'fal-ai/kling-video/o3/pro/reference-to-video',
    label: 'Kling O3 Pro',
    // fal accepts 16:9, 9:16 and 1:1; Create Video still offers only 9:16 and 1:1 (the models API).
    ratios: ['9:16', '1:1', '16:9'],
    // fal accepts 3-15 s as strings "3".."15".
    durationsSec: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    // fal documents "Maximum 4 total (elements + reference images)" only for requests with a video; the app sends none, and takes up to 7 like the
    // reference site's Marketing Studio Advanced (migration 0022). Create Video still sends at most 4 (the jobs API).
    maxImages: 7,
    // fal states no output resolution and the schema has no resolution input; B.5a measured the canary clip at 1080x1920 (scripts/bakeoff/rubric.md).
    outputResolution: '1080p',
    // Audio off: $0.112 per second (audio on is $0.14).
    usdPerSecond: 0.112,
    // The queue status carries only metrics.inference_time and the result is the model output; no billed amount.
    billedAmountField: null,
    thrift: { durationSec: 5, resolution: '1080p' },
    sources: {
      ratios: { url: FAL_KLING_SCHEMA, readAt: '2026-10-26' },
      durationsSec: { url: FAL_KLING_SCHEMA, readAt: '2026-10-26' },
      maxImages: { url: FAL_KLING_SCHEMA, readAt: '2026-10-26' },
      outputResolution: { url: 'scripts/bakeoff/rubric.md', readAt: READ_AT },
      usdPerSecond: { url: FAL_KLING_PAGE, readAt: READ_AT },
      billedAmountField: { url: 'https://fal.ai/docs/model-apis/model-endpoints/queue', readAt: READ_AT },
    },
  },
];

/** The first reason the model refuses a request, or null when it accepts it. */
export const validateRequest = (model: ModelConfig, req: { ratio: string; durationSec: number; imageCount: number }): string | null => {
  if (!(model.ratios as string[]).includes(req.ratio)) return `ratio ${req.ratio} is not offered`;
  if (!model.durationsSec.includes(req.durationSec)) return `duration ${req.durationSec} s is not offered`;
  if (req.imageCount < 1 || req.imageCount > model.maxImages) return `${req.imageCount} images; ${model.maxImages} at most`;
  return null;
};

/**
 * USD per second with native audio on, by endpoint: the endpoints whose request builder sends the audio switch (fal.ts), at the price their fal model
 * page states (read 2026-10-26, https://fal.ai/models/<endpoint>), for the resolution the builder asks for. Kling O3 Pro $0.112 -> $0.14, Kling 3.0 Pro
 * $0.112 -> $0.168, Kling 2.6 Pro $0.07 -> $0.14, Veo 3.1 $0.20 -> $0.40 (720p/1080p), Veo 3.1 Lite $0.03 -> $0.05 and Fast $0.10 -> $0.15 (720p; model pages read 2026-11-26), Seedance 1.5 Pro $1.20 -> $2.40 per million tokens (so twice the
 * stored $0.0259). Seedance 2.0 and 2.5, FLUX 3 and PixVerse V7 price by resolution and tokens only, so audio costs nothing more. Veo 3.1 on Vertex (vertex-video.ts) lists $0.20 -> $0.40 per 1 count at
 * 720p, an estimate that takes one count as one second (migration 0042). Seedance 2.x on BytePlus (byteplus.ts sends generate_audio) bills the clip's
 * tokens with or without sound: the paid canary of 2026-11-08 (scripts/byteplus-canary.ts) billed 21,780 tokens a second for 5 s of Seedance 2.0 with sound
 * against the 21,600 of the silent row, so sound is the row's own price (migration 0056); Fast and Mini billed the same 21,780 in their canaries of the same day. The mock endpoint takes the switch so the specs can drive it; a mock
 * job books 0 regardless.
 */
export const AUDIO_USD_PER_SECOND: Record<string, number> = {
  'fal-ai/kling-video/o3/pro/reference-to-video': 0.14,
  'fal-ai/kling-video/v3/pro/image-to-video': 0.168,
  'fal-ai/kling-video/v2.6/pro/image-to-video': 0.14,
  'fal-ai/veo3.1/image-to-video': 0.4,
  'fal-ai/veo3.1/lite/image-to-video': 0.05,
  'fal-ai/veo3.1/fast/image-to-video': 0.15,
  'fal-ai/bytedance/seedance/v1.5/pro/image-to-video': 0.0518,
  'bytedance/seedance-2.0/us/image-to-video': 0.3024,
  'bytedance/seedance-2.0/us/reference-to-video': 0.3024,
  'bytedance/seedance-2.5/us/image-to-video': 0.473,
  'bytedance/seedance-2.5/us/reference-to-video': 0.473,
  'blackforestlabs/flux-3/image-to-video': 0.29,
  'blackforestlabs/flux-3/keyframes-to-video': 0.29,
  'pixverse/v7/image-to-video': 0.0711,
  'veo-3.1-generate-001': 0.4,
  'dreamina-seedance-2-0-260128': 0.1512,
  'dreamina-seedance-2-0-fast-260128': 0.121,
  'dreamina-seedance-2-0-mini-260615': 0.0756,
  'dreamina-seedance-2-5-260628': 0.2312,
  mock: 0,
};

/**
 * The endpoints that always make sound: their fal schemas have no audio switch, and the owner's paid test of 2026-11-04 (migration 0060) heard real
 * speech from each at the row's own price, so audio on costs the stored price and the switch cannot turn it off. Gemini Omni 1.2 Flash on Vertex
 * (vertex-omni.ts) is listed too: Google states it generates native audio and the video pages show no switch to turn it off. MiniMax H3 Max Turbo
 * image-to-video is listed after the canary of 2026-11-26 (job 7bfdcccb, 480p, 5 s): its clip carried an audible track (mean -23.8 dB). Kling 4.0, the storyboard's seamless video
 * (migration 0136), has no switch either and the owner's paid call of 2026-12-01 came back with an AAC track at the row's $0.157.
 */
export const ALWAYS_AUDIO: ReadonlySet<string> = new Set(['google/gemini-omni-flash/v1.2/reference-to-video', 'gemini-omni-1.2-flash', 'minimax/h3-max/reference-to-video', 'xai/grok-imagine-video/reference-to-video', 'fal-ai/wan/v2.7/reference-to-video', 'minimax/h3-max-turbo/image-to-video', 'kling/v4/image-to-video']);

/**
 * The model's price per second for a job, with audio on when `audio` is 'on' (a job's params.audio); undefined when the endpoint cannot make audio.
 * The audio prices above are for the resolution the endpoint's first row stores, so a row of the same endpoint at a dearer resolution (Seedance 2.5 at 1080p, where sound
 * is free too) keeps its own price: sound never costs less than the silent clip (the mock endpoint's 0 aside).
 */
export const usdPerSecondFor = (model: { endpoint: string; usdPerSecond: number | string }, audio: string | undefined): number | string | undefined =>
  audio !== 'on' || ALWAYS_AUDIO.has(model.endpoint) ? model.usdPerSecond : Object.hasOwn(AUDIO_USD_PER_SECOND, model.endpoint) ? (AUDIO_USD_PER_SECOND[model.endpoint] === 0 ? 0 : Math.max(Number(model.usdPerSecond), AUDIO_USD_PER_SECOND[model.endpoint]!)) : undefined;

/**
 * What a reference video (params.videoAssetId) does to a Run's price, by endpoint, from the fal model pages (read 2026-11-06, https://fal.ai/models/<endpoint>):
 * `usd` is the price per second at 720p with a video given, `billsInput` that the reference's seconds are billed too.
 * Seedance 2.0 US Reference (read again 2026-12-24): $0.014 per 1,000 tokens, tokens = height x width x (input s + output s) x 24 / 1024, x0.614 with a video input,
 * "roughly $0.1857 per second" with video inputs at 720p (the $0.3024 price x 0.614; the page does not say which seconds that figure counts, the formula counts input and output).
 * Seedance 2.5 US Reference: $0.0214 per 1,000 tokens, the same formula, "roughly $0.2838 per second of generated video" at 720p with video (the $0.473 x 0.6), and
 * "with video references, you will be charged for both input and output videos". Kling O3 Pro Video to Video Reference
 * (https://fal.ai/models/fal-ai/kling-video/o3/pro/video-to-video/reference): "for every second of video you generated you will be charged $0.168", with no audio
 * price and no audio switch in its schema, so audio on or off books the same. Gemini Omni Flash 1.2 Reference (read again 2026-12-25): "reference videos contribute billable input tokens" on top of
 * the output's $0.0819 a second; Google counts "up to 5792 tokens per video second" of input at $1.50 per million (https://cloud.google.com/vertex-ai/generative-ai/pricing), so `inputUsd` is that most.
 * The Seedance rates are per second at the 720p tier, which is one pixel area for every ratio (a 1:1 clip is 960x960, verified 2026-11-06 in Leonardo's Seedance 2.0 size table, https://docs.leonardo.ai/v1.0/docs/seedance-20: 720p is 1280x720, 720x1280 or 960x960).
 * The Kling key is the image row's endpoint: the request builder switches to the video-to-video sibling when a video is given (fal.ts).
 */
export const VIDEO_REF_USD: Record<string, { usd: number; billsInput: boolean; /** The price of a reference second, where it is not `usd`. */ inputUsd?: number }> = {
  'bytedance/seedance-2.0/us/reference-to-video': { usd: 0.1857, billsInput: true },
  'bytedance/seedance-2.5/us/reference-to-video': { usd: 0.2838, billsInput: true },
  'fal-ai/kling-video/o3/pro/reference-to-video': { usd: 0.168, billsInput: false },
  'google/gemini-omni-flash/v1.2/reference-to-video': { usd: 0.0819, billsInput: true, inputUsd: 0.008688 },
};

/**
 * The price per second of output for a Run with a reference video of `refSec` seconds, so that rate x `durationSec` is the whole bill (the ledger and the worker
 * only know a rate per output second). An endpoint that is not in VIDEO_REF_USD keeps `usdPerSecond`.
 */
export const usdPerSecondWithVideo = (endpoint: string, usdPerSecond: number | string, durationSec: number, refSec: number): number | string => {
  if (!Object.hasOwn(VIDEO_REF_USD, endpoint)) return usdPerSecond;
  const { usd, billsInput, inputUsd = usd } = VIDEO_REF_USD[endpoint]!;
  return (usd * durationSec + (billsInput ? inputUsd * refSec : 0)) / durationSec;
};

/** An image's stored size (assets.width and height); null, or null sides, when it is not known: an input uploaded before 2026-12-25. */
export type ImageSize = { width: number | null; height: number | null } | null;

/**
 * USD per input image of a video Run, by endpoint (read 2026-12-25). Grok Imagine Reference: "$0.002 for image input" (https://fal.ai/models/xai/grok-imagine-video/reference-to-video), which xAI charges
 * for each image (https://docs.x.ai/docs/pricing). Gemini Omni 1.2 Flash: 1,120 input tokens an image at $1.50 per million (https://cloud.google.com/vertex-ai/generative-ai/pricing); on fal its Reference
 * page says "reference images [...] contribute billable input tokens" (https://fal.ai/models/google/gemini-omni-flash/v1.2/reference-to-video).
 * Left out: Omni and Grok 1.5 image-to-video on fal, whose pages are unclear on whether the one opening image is billed.
 */
const VIDEO_INPUT_IMAGE_USD: Record<string, number> = {
  'xai/grok-imagine-video/reference-to-video': 0.002,
  'google/gemini-omni-flash/v1.2/reference-to-video': 0.00168,
  'gemini-omni-1.2-flash': 0.00168,
};

/**
 * The reference tokens of an image on MiniMax H3 Max Reference: 32 x 32 for a square and 32 more for each further 1/32 of its longer side, up to 5:2, the longest shape fal takes. That is fal's table
 * (1,024 square, 1,376 at 4:3, 1,824 at 16:9, 2,560 at 5:2), either way up. An image of unknown size counts as 9:16.
 */
const h3ImageTokens = (size: ImageSize): number =>
  size?.width && size.height ? 32 * Math.min(80, Math.ceil((32 * Math.max(size.width, size.height)) / Math.min(size.width, size.height))) : 1824;

/**
 * What the input images add to a video Run. MiniMax H3 Max Reference: 4,096 reference tokens are free, then $0.02 per 1,000 (https://fal.ai/models/minimax/h3-max/reference-to-video, read 2026-12-25).
 * shortcut: its end frame uses the same allowance by the output's size, not its own (width x height / 1,024: 1,008 at 16:9 768p), so callers pass it as unknown: at most $0.03 too much at 480p and
 * $0.02 too little at 1080p. Reference audio (80 tokens a second, $0.024 for 15 s) is left out. Price both from the output once this function knows its resolution.
 */
const inputImagesUsd = (endpoint: string, images: readonly ImageSize[]): number =>
  endpoint === 'minimax/h3-max/reference-to-video'
    ? (Math.max(0, images.reduce((sum, i) => sum + h3ImageTokens(i), 0) - 4096) * 0.02) / 1000
    : Object.hasOwn(VIDEO_INPUT_IMAGE_USD, endpoint)
      ? VIDEO_INPUT_IMAGE_USD[endpoint]! * images.length
      : 0;

/** The whole price of a video Run: `usdPerSecond` for its length, with what its reference video (`refSec` seconds, 0 for none) and its images (the end frame is one more, of unknown size) add on this endpoint. */
export const videoRunUsd = (endpoint: string, usdPerSecond: number | string, durationSec: number, images: readonly ImageSize[], refSec: number): string =>
  (Number(estimateUsd(refSec > 0 ? usdPerSecondWithVideo(endpoint, usdPerSecond, durationSec, refSec) : usdPerSecond, durationSec)) + inputImagesUsd(endpoint, images)).toFixed(4);

/** The USD a Run of `durationSec` reserves at the model's price, as a 4-decimal string (a mock job books 0 in the ledger regardless). */
export const estimateUsd = (usdPerSecond: number | string, durationSec: number): string => (Number(usdPerSecond) * durationSec).toFixed(4);
