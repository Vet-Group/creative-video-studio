// M.6: the real adapters, each wired only when its key is set, so a worker without keys still runs the mock models and the tests.
import { createFalEnhancer, createOpenAiEnhancer } from '@cvs/core/enhance';
import { createFalSuggester, createOpenAiSuggester } from '@cvs/core/suggest';
import { createFalImageProvider, createFalProvider } from '@cvs/core/providers/fal';
import type { ReadImage } from '@cvs/core/providers/http';
import type { VideoProvider } from '@cvs/core/providers';
import { createByteplusImageProvider, createByteplusProvider } from '@cvs/core/providers/byteplus';
import { createVertexImageProvider } from '@cvs/core/providers/vertex';
import { pinToAccounts, type VertexAccount, vertexAccounts } from '@cvs/core/providers/vertex-accounts';
import { createVertexOmniProvider, VERTEX_OMNI_MODEL } from '@cvs/core/providers/vertex-omni';
import { createVertexVideoProvider } from '@cvs/core/providers/vertex-video';
import { readFalBalance } from '@cvs/core/providers/balances';
import sharp from 'sharp';
import type { SendLark } from '@cvs/core/lark';
import { falNext } from './fal-next';
import { slowFastClip } from './media';
import { failoverOnBilling } from './vertex-accounts';
import type { WorkerDeps } from './worker';
import { deleteObject, getObject, putObject } from './storage';

// Inputs are inlined as base64 in the JSON body. In the bake-off a provider reset a 3.8 MB body while 3.7 MB passed, so with up to 4 images
// each one is kept at or under 600 KB (4 x 600 KB is about 3.2 MB of base64). The videos are 1080p at most, so 2048 px loses nothing.
export const MAX_INLINE_BYTES = 600_000;
const MAX_SIDE = 2048;

/** An image that is small enough passes through untouched; a larger one is turned upright and re-encoded until it fits: JPEG, or WebP when it has transparency. */
export async function fitForInline(bytes: Uint8Array, contentType: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const { width = Infinity, height = Infinity, hasAlpha } = await sharp(bytes).metadata();
  if (bytes.byteLength <= MAX_INLINE_BYTES && Math.max(width, height) <= MAX_SIDE) return { bytes, contentType };
  for (const [side, quality] of [[MAX_SIDE, 85], [MAX_SIDE, 70], [1536, 70], [1024, 70], [768, 60]] as const) {
    const img = sharp(bytes).rotate().resize(side, side, { fit: 'inside', withoutEnlargement: true });
    const out = await (hasAlpha ? img.webp({ quality }) : img.jpeg({ quality, mozjpeg: true })).toBuffer();
    if (out.byteLength <= MAX_INLINE_BYTES) return { bytes: new Uint8Array(out), contentType: hasAlpha ? 'image/webp' : 'image/jpeg' };
  }
  throw new Error(`the image cannot be brought under ${MAX_INLINE_BYTES} bytes`);
}

/** The image turned upright and centre-cropped to `ratio` ('9:16'), for endpoints whose video follows the input image's shape. */
export async function cropToRatio(bytes: Uint8Array, ratio: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const [rw, rh] = ratio.split(':').map(Number);
  if (!rw || !rh) throw new Error(`cannot crop to ratio ${ratio}`);
  const upright = await sharp(bytes).rotate().toBuffer();
  const { width = 0, height = 0, hasAlpha } = await sharp(upright).metadata();
  const w = Math.min(width, Math.round((height * rw) / rh));
  const h = Math.min(height, Math.round((width * rh) / rw));
  const img = sharp(upright).extract({ left: Math.floor((width - w) / 2), top: Math.floor((height - h) / 2), width: w, height: h });
  const out = await (hasAlpha ? img.png() : img.jpeg({ quality: 92, mozjpeg: true })).toBuffer();
  return { bytes: new Uint8Array(out), contentType: hasAlpha ? 'image/png' : 'image/jpeg' };
}

/**
 * The image turned upright and padded to `ratio` ('9:16') without cutting or scaling it: the original sits centred, and each band takes the mean colour of the
 * 4 px edge beside it (a two-tone backdrop gets a matching band on each side). A transparent image is flattened onto white first, even when it is at the ratio.
 */
export async function padToRatio(bytes: Uint8Array, ratio: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const [rw, rh] = ratio.split(':').map(Number);
  if (!rw || !rh) throw new Error(`cannot pad to ratio ${ratio}`);
  const upright = await sharp(bytes).rotate().flatten({ background: '#ffffff' }).toBuffer();
  const { width: W = 0, height: H = 0 } = await sharp(upright).metadata();
  const [w, h] = [Math.max(W, Math.round((H * rw) / rh)), Math.max(H, Math.round((W * rh) / rw))];
  const [top, left] = [Math.floor((h - H) / 2), Math.floor((w - W) / 2)];
  const [tw, th] = [Math.min(4, W), Math.min(4, H)];
  // Only one axis grows, so each band's colour comes from the original and the bands can be added in any order.
  // The strip is buffered before stats(): in sharp a chained extract().stats() measures the whole image.
  let img = upright;
  for (const [side, size, region] of [
    ['top', top, { left: 0, top: 0, width: W, height: th }], ['bottom', h - H - top, { left: 0, top: H - th, width: W, height: th }],
    ['left', left, { left: 0, top: 0, width: tw, height: H }], ['right', w - W - left, { left: W - tw, top: 0, width: tw, height: H }],
  ] as const) {
    if (!size) continue;
    const [r, g, b] = (await sharp(await sharp(upright).extract(region).toBuffer()).stats()).channels.slice(0, 3).map((c) => Math.round(c.mean));
    img = await sharp(img).extend({ [side]: size, background: { r, g, b } }).toBuffer();
  }
  return { bytes: new Uint8Array(await sharp(img).jpeg({ quality: 92, mozjpeg: true }).toBuffer()), contentType: 'image/jpeg' };
}

/**
 * `asset://<id>` is an input asset in MinIO: the adapters inline an image as a data URL before any call to the provider, cropped or padded when asked, shrunk by fitForInline.
 * An audio clip passes as it is and so does a video (fal uploads it), unless it runs faster than the models take: slowFastClip re-encodes that one.
 */
export const assetReader = (pool: WorkerDeps['pool'], read: (key: string) => Promise<Uint8Array> = getObject): ReadImage => {
  const reader: ReadImage = async (url, opts) => {
    const { rows } = await pool.query('select s3_key, mime from assets where id = $1 and deleted_at is null', [url.replace(/^asset:\/\//, '')]);
    if (!rows[0]) throw new Error('asset not found');
    const bytes = await read(rows[0].s3_key);
    if (rows[0].mime.startsWith('video/')) return slowFastClip(bytes, rows[0].mime);
    if (rows[0].mime.startsWith('audio/')) return { bytes, contentType: rows[0].mime };
    // A mask is sent at the size its photo is sent at (the paint-to-fix app): fitForInline may have shrunk the photo, and the model refuses a mask of another size. Nearest-neighbour and a
    // threshold keep it two-tone, and it stays an opaque PNG however large, as fitForInline would turn it into a JPEG.
    if (opts?.like) {
      const { width, height } = await sharp((await reader(opts.like, { upright: true })).bytes).metadata();
      return { bytes: new Uint8Array(await sharp(bytes).flatten({ background: '#000000' }).resize(width, height, { fit: 'fill', kernel: 'nearest' }).greyscale().threshold(128).png().toBuffer()), contentType: 'image/png' };
    }
    // The photo the member painted on (the paint-to-fix app) is the one the browser shows, turned upright by its rotation tag; fitForInline only does that when it re-encodes, so a small one is turned here.
    if (opts?.upright && ((await sharp(bytes).metadata()).orientation ?? 1) > 1) return fitForInline(new Uint8Array(await sharp(bytes).rotate().toBuffer()), rows[0].mime);
    // A cutout's transparent backdrop is put on white, as padToRatio does for the end frame; the providers' handling of alpha is untested.
    if (!opts?.ratio && opts?.flatten && (await sharp(bytes).metadata()).hasAlpha) {
      return fitForInline(new Uint8Array(await sharp(bytes).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer()), 'image/jpeg');
    }
    if (!opts?.ratio) return fitForInline(bytes, rows[0].mime);
    const fitted = await (opts.pad ? padToRatio : cropToRatio)(bytes, opts.ratio);
    return fitForInline(fitted.bytes, fitted.contentType);
  };
  return reader;
};

/**
 * fal, Vertex and BytePlus serve video and image models. Vertex has one provider per account (a key file each), and a new job
 * goes to the account the credits guard made active (settings.vertex_active_project); `vertexAccounts` is that list, for the guard.
 */
export function realProviders(
  pool: WorkerDeps['pool'], env: NodeJS.ProcessEnv = process.env, read?: (key: string) => Promise<Uint8Array>, send?: SendLark,
  /** Runs the Vertex credits guard; called when Google refuses an account's calls because its billing is disabled (vertex-accounts.ts). */
  rerunVertexGuard: () => Promise<unknown> = async () => undefined,
  /** Sent to fal with every video and image request: fal drops one that no runner started within this many seconds. */
  startTimeoutSec?: number,
): Pick<WorkerDeps, 'providers' | 'imageProviders' | 'enhance' | 'suggest'> & { vertexAccounts: VertexAccount[] } {
  const readImage = assetReader(pool, read);
  const providers: WorkerDeps['providers'] = {};
  const imageProviders: NonNullable<WorkerDeps['imageProviders']> = {};
  let enhance: WorkerDeps['enhance'];
  let suggest: WorkerDeps['suggest'];
  if (env.FAL_KEY) {
    providers.fal = createFalProvider({ apiKey: env.FAL_KEY, readImage, startTimeoutSec });
    imageProviders.fal = createFalImageProvider({ apiKey: env.FAL_KEY, readImage, startTimeoutSec });
    // A second fal account (FAL_KEY_NEXT, the team) takes the new jobs once FAL_KEY's account runs out (fal-next.ts).
    if (env.FAL_KEY_NEXT) {
      const o = { pool, readPersonal: () => readFalBalance({ key: env.FAL_KEY }), send };
      providers.fal = falNext(providers.fal, createFalProvider({ apiKey: env.FAL_KEY_NEXT, readImage, startTimeoutSec }), o);
      imageProviders.fal = falNext(imageProviders.fal, createFalImageProvider({ apiKey: env.FAL_KEY_NEXT, readImage, startTimeoutSec }), o);
    }
    enhance = createFalEnhancer({ apiKey: env.FAL_KEY });
    suggest = createFalSuggester({ apiKey: env.FAL_KEY });
  }
  // The LLM calls (Enhance, suggestions, translations) go to OpenAI when its key is set, else stay on fal.
  if (env.OPENAI_API_KEY) {
    enhance = createOpenAiEnhancer({ apiKey: env.OPENAI_API_KEY });
    suggest = createOpenAiSuggester({ apiKey: env.OPENAI_API_KEY });
  }
  if (env.BYTEPLUS_ARK_API_KEY) {
    providers.byteplus = createByteplusProvider({ apiKey: env.BYTEPLUS_ARK_API_KEY, readImage });
    imageProviders.byteplus = createByteplusImageProvider({ apiKey: env.BYTEPLUS_ARK_API_KEY, readImage });
  }
  const accounts = vertexAccounts(env);
  if (accounts.length) {
    const active = async () => ((await pool.query('select vertex_active_project from settings where id = 1')).rows[0]?.vertex_active_project as string | null) ?? null;
    const videoReadImage: typeof readImage = async (url, opts) => {
      const image = await readImage(url, opts);
      if (image.contentType !== 'image/webp') return image;
      return { bytes: new Uint8Array(await sharp(image.bytes).png().toBuffer()), contentType: 'image/png' };
    };
    // One Vertex video provider per account over both adapters: Gemini Omni (Interactions API, global) by its endpoint, Veo (us-central1) for the rest.
    const vertexVideo = (project: string, key: VertexAccount['key']): VideoProvider => {
      const veo = createVertexVideoProvider({ key, project, region: 'us-central1', readImage: videoReadImage });
      const omni = createVertexOmniProvider({ key, project, readImage });
      const by = (model: { endpoint: string }) => (model.endpoint === VERTEX_OMNI_MODEL ? omni : veo);
      return { submit: (req) => by(req.model).submit(req), status: (job) => by(job.model).status(job), cancel: (job) => by(job.model).cancel(job) };
    };
    providers.vertex = pinToAccounts(accounts.map(({ project, key }) => [project, failoverOnBilling(project, vertexVideo(project, key), rerunVertexGuard)]), active);
    imageProviders.vertex = pinToAccounts(
      accounts.map(({ project, key }) => [project, failoverOnBilling(project, createVertexImageProvider({ key, project, region: env.GOOGLE_CLOUD_LOCATION || undefined, readImage, store: { put: putObject, get: getObject, delete: deleteObject } }), rerunVertexGuard)]),
      active,
    );
  }
  return { providers, imageProviders, enhance, suggest, vertexAccounts: accounts };
}
