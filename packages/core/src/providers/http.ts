import { estimateUsd } from '../models';
import type { ImageProviderJob, ProviderJob, SubmitRequest } from './types';

/** A provider answered with a non-2xx status; `body` keeps the response text for isFundingRefusal. */
export class ProviderHttpError extends Error {
  readonly status: number;
  readonly body: string;
  /** The response headers, where a caller needs one (fal's X-Fal-Request-Timeout-Type). */
  readonly headers?: Headers;
  // Fields are declared out here, not as constructor parameter properties, so the scripts can run this file under Node's type stripping.
  constructor(status: number, body: string, message: string, headers?: Headers) {
    super(message);
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

/**
 * True when the provider refused for lack of credit or billing, which is not a render failure (plan, Credit thrift).
 * 402 is the expected code; fal is reported to answer 403 "User is locked. Reason: Exhausted balance", so any 4xx whose body names a balance
 * problem counts too. A 429 is a rate limit whatever its body says ("add a payment method" is a plan-tier hint). B.5a confirms the real
 * codes against the live APIs.
 */
export const isFundingRefusal = (e: unknown): boolean =>
  e instanceof ProviderHttpError &&
  e.status !== 429 &&
  (e.status === 402 || (e.status >= 400 && e.status < 500 && /balance|billing|credit|locked|payment/i.test(e.body)));

export type Fetch = typeof fetch;

/** Reads the bytes behind a non-https image URL (the worker's `asset://<id>`); with `ratio` ('9:16') the image is centre-cropped to it first, or padded to it with `pad`. */
/** `flatten`: an image with transparency is put on white first (a padded Run's references, which are read as they are). `upright`: an image carrying a rotation tag is turned upright first, as the browser shows it. `like`: a mask (the paint-to-fix app's) is read as a two-tone image of the size the image `like` names is sent at. */
export type ReadImage = (url: string, opts?: { ratio?: string; pad?: boolean; flatten?: boolean; like?: string; upright?: boolean }) => Promise<{ bytes: Uint8Array; contentType: string }>;

/** Every request after submit gets a bounded wait, so a stuck provider cannot hang a poll. */
export const timeout = (ms = 30_000): AbortSignal => AbortSignal.timeout(ms);

/** A response body as text, refused past `max` bytes so a misbehaving server cannot fill memory. */
export async function boundedText(res: Response, what: string, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error(`${what} returned an empty response`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new Error(`${what} response exceeds ${max} bytes`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function sendJson(f: Fetch, what: string, url: string, init: RequestInit): Promise<unknown> {
  const res = await f(url, init);
  const text = await res.text();
  if (!res.ok) throw new ProviderHttpError(res.status, text, `${what}: HTTP ${res.status} ${text.slice(0, 500)}`, res.headers);
  return text ? JSON.parse(text) : {};
}

/**
 * https: URLs pass through, and so do data URLs the worker made itself (a seamless pattern's tile sent back for repair, apps/worker/src/seamless.ts). Any other scheme is read with `readImage` and inlined as a data URL, before any network call to the provider, so a
 * failed read submits nothing. shortcut: both providers document data URLs for inputs, but neither readable doc page shows a plain-HTTP upload
 * endpoint (fal CDN); the worker shrinks inputs instead (apps/worker/src/real-providers.ts), and inputs that still add up
 * to more than MAX_INLINE_CHARS are refused here, because the bake-off saw a provider reset a 3.8 MB body with no answer.
 */
export const MAX_INLINE_CHARS = 3_600_000;

export async function resolveImages(urls: string[], readImage?: ReadImage, opts?: { ratio?: string; pad?: boolean; flatten?: boolean; like?: string; upright?: boolean; maxChars?: number }): Promise<string[]> {
  const out = await Promise.all(
    urls.map(async (url) => {
      if (url.startsWith('https:') || url.startsWith('data:')) return url;
      if (!readImage) throw new ImageReadError(`image ${url.split(':')[0]}: URL needs a readImage resolver`);
      try {
        const { bytes, contentType } = await readImage(url, opts);
        return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;
      } catch (e) {
        throw new ImageReadError(`image ${url.split(':')[0]}: ${(e as Error).message}`);
      }
    }),
  );
  const chars = out.reduce((a, u) => a + (u.startsWith('data:') ? u.length : 0), 0);
  const max = opts?.maxChars ?? MAX_INLINE_CHARS;
  if (chars > max) throw new ImageReadError(`the inlined images add up to ${chars} characters, over the ${max} a provider is known to accept`);
  return out;
}

/** The app writes [Image1], [Image2]; each schema names them its own way. A digit right after the token gets a space, so "[Image1]2" does not become @Image12. */
export const imageTokens = (prompt: string, name: (n: string) => string) => prompt.replace(/\[Image(\d+)\](\d?)/g, (_, n: string, d: string) => `${name(n)}${d ? ` ${d}` : ''}`);
export const plainImage = (n: string) => `image ${n}`;
/** The app writes the reference video as [Video1]; the endpoints that take one name it @Video1, or (Gemini Omni, which takes them in list order) say "the reference video". */
export const videoTokens = (prompt: string, name: (n: string) => string) => prompt.replace(/\[Video(\d+)\](\d?)/g, (_, n: string, d: string) => `${name(n)}${d ? ` ${d}` : ''}`);

/** An input image could not be read, measured or accepted locally; thrown before any network call, so nothing was submitted or billed (the worker releases the estimate). */
/** An input refused before any call to the provider (unreadable, too large, or a request the builder cannot make): nothing was sent, so the worker releases the estimate. */
export class ImageReadError extends Error {}

// The provider job id carries the requested duration ("5:abc123"), so status() can estimate the cost after a worker restart.
export const packJobId = (durationSec: number, id: string): string => `${durationSec}:${id}`;

export function unpackJobId(job: ProviderJob): { durationSec: number; id: string } {
  const m = /^([1-9]\d*):(.+)$/.exec(job.providerJobId);
  if (!m) throw new Error(`provider job id "${job.providerJobId}" has no positive duration prefix`);
  return { durationSec: Number(m[1]), id: m[2]! };
}

/** Neither API returns a billed amount (billedAmountField is null), so a final state costs usdPerSecond x requested duration. */
export const estimate = (req: Pick<SubmitRequest, 'model'>, durationSec: number) => ({
  costUsd: Number(estimateUsd(req.model.usdPerSecond, durationSec)),
  costSource: 'estimate' as const,
});

/** An image job costs the model's price for its resolution; neither API returns a billed amount. */
export function imageEstimate(job: Pick<ImageProviderJob, 'model' | 'resolution'>) {
  const price = job.model.imagePrices[job.resolution];
  if (price === undefined) throw new Error(`model ${job.model.id} has no price for resolution ${job.resolution}`);
  return { costUsd: Number(price), costSource: 'estimate' as const };
}

/** A width and height in the ratio with about `pixels` pixels in total, each a multiple of 16. */
export function sizeFor(ratio: string, pixels: number): { width: number; height: number } {
  const [w, h] = ratio.split(':').map(Number) as [number, number];
  const round = (n: number) => Math.round(n / 16) * 16;
  return { width: round(Math.sqrt((pixels * w) / h)), height: round(Math.sqrt((pixels * h) / w)) };
}
