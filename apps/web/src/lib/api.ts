// Browser-side helpers: the JSON fetch wrapper and the shapes of the API responses the pages read.

import type { FailureReason } from './job-failure';
import type { QcView } from './qc';
import { refusalText } from './refusals';
import { loginFor } from './return-to';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Seconds from the X-Retry-After header of a limiter refusal, else null. */
    readonly retryAfter: number | null = null,
    /** The machine-readable code of a better-auth refusal, such as USER_NOT_VERIFIED, else null. */
    readonly code: string | null = null,
    /** The server's current price, in USD, on a refusal because the price shown was too low (a rerun), else null. */
    readonly estimateUsd: string | null = null,
  ) {
    super(message);
  }
}

// Set by a sign-out: a call still in flight then gets a 401, which must not send the user to /login?next=<this page> over the plain /login.
let signingOut = false;
export const startSignOut = () => {
  signingOut = true;
};

// A password change deletes every session before it sets the new cookie: a call sent on the old one meanwhile gets a 401 that is not a sign-out.
let rotating = 0;
let rotations = 0;
/** Runs a call that replaces the session cookie; a 401 for any call sent before it ends does not send the user to the login. */
export async function rotatingSession<T>(run: () => Promise<T>): Promise<T> {
  rotating++;
  try {
    return await run();
  } finally {
    rotating--;
    rotations++;
  }
}

/**
 * A write carries the workspace the page rendered with (the layout's `cvs-workspace` meta), so the server refuses it (409 workspace_changed) when this
 * tab's workspace is no longer the browser's (docs/WORKSPACES.md §3). Pages outside the app layout have no meta and send none.
 */
export function withWorkspace(init?: RequestInit): RequestInit | undefined {
  const method = (init?.method ?? 'GET').toUpperCase();
  const workspace = typeof document === 'undefined' ? null : document.querySelector?.('meta[name="cvs-workspace"]')?.getAttribute('content');
  if (!workspace || method === 'GET' || method === 'HEAD') return init;
  const headers = new Headers(init?.headers);
  headers.set('x-cvs-workspace', workspace);
  return { ...init, headers };
}

/** Dispatched on window when a write is refused because another tab switched the browser's workspace (409 workspace_changed); the shell offers a reload. */
export const WORKSPACE_CHANGED_EVENT = 'cvs:workspace-changed';

/** Fetches a route and returns its JSON. A 401 outside the login page sends the user there, to come back to this page after the sign-in; any other failure throws an ApiError carrying the server's message. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const sentAt = rotations;
  const res = await fetch(path, withWorkspace(init));
  const body = (await res.json().catch(() => null)) as (T & { error?: string; code?: string; estimateUsd?: string }) | null;
  const stale = rotating > 0 || sentAt !== rotations;
  if (res.status === 401 && !signingOut && !stale && window.location.pathname !== '/login') window.location.assign(loginFor(window.location.pathname + window.location.search));
  if (res.status === 409 && body?.error === 'workspace_changed') window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`, Number(res.headers.get('x-retry-after')) || null, body?.code ?? null, body?.estimateUsd ?? null);
  return body as T;
}

/** The member's words for a Run refused because its store is another team's (lib/billing.ts STORE_TEAM_CODE). */
export const STORE_TEAM_TEXT = 'Cửa hàng này thuộc team khác. Bạn chỉ tạo được cho cửa hàng của team mình: hãy chọn lại cửa hàng hoặc để trống.';

/**
 * A readable message for a failed call: the server's text for the cap refusals (429) and for any 4xx it wrote in Vietnamese, a store of another team said so,
 * a known English refusal of a bad input (400, 409, 413, 422) in Vietnamese (refusals.ts); anything else (a 5xx, a code such as workspace_changed) is the fallback.
 */
export function errorText(e: unknown, fallback: string): string {
  if (!(e instanceof ApiError)) return fallback;
  if (e.status === 429) return e.message;
  if (e.code === 'store_not_in_team') return STORE_TEAM_TEXT;
  if (e.status >= 400 && e.status < 500 && /[À-ỹ]/.test(e.message)) return e.message;
  return ([400, 409, 413, 422].includes(e.status) && refusalText(e.message)) || fallback;
}

/** An image asset's small JPEG for tiles, or with `w` (1600, the one other size the route serves) its larger preview; open or download the original through `/content`. */
export const thumbUrl = (id: string, w?: number) => `/api/assets/${id}/thumb${w ? `?w=${w}` : ''}`;

export const sendJson = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export async function signOut() {
  startSignOut();
  await api('/api/auth/sign-out', sendJson('POST', {})).catch(() => null);
  window.location.assign('/login');
}

export type JobStatus = 'queued' | 'submitting' | 'running' | 'succeeded' | 'failed' | 'failed_unknown' | 'timed_out';

export interface TrayJob {
  id: string;
  status: JobStatus;
  error: string | null;
  /** Set when the provider refused the job's input image: a retry with the same inputs cannot succeed. */
  failureReason: FailureReason | null;
  /** The model a job refused for a real person or its sound can be re-run on (a button: its fal twin, or for a video refused for a real person the best-scoring model off BytePlus) with the price of that run, else null. */
  twin: { modelId: string; label: string; provider: string; estimateUsd: string | null } | null;
  isMock: boolean;
  feature: string;
  ratio: string;
  durationSec: number;
  /** The resolution of an image job (its duration is 0), else null. */
  resolution: string | null;
  modelId: string;
  retryOf: string | null;
  retried: boolean;
  outputAssetId: string | null;
  posterAssetId: string | null;
  createdAt: string;
  /** When the provider took the job (it ran from then on); null while it is queued or being sent. */
  startedAt: string | null;
  /** While the provider still queues a running job: how many of its requests are ahead (fal only, migration 0099); else null. */
  providerQueue: number | null;
  finishedAt: string | null;
  /** The member's own words, when kept. */
  text: string | null;
  inputAssetIds: string[];
  /** How many of a Try On job's inputs are garments (after the person, before the background). */
  garments: number | null;
  /** A Fashion Model Generator job's traits as JSON; null for any other job. */
  traits: string | null;
  format: string | null;
  /** Unboxing's photo roles in the order of `inputAssetIds`. */
  roles: string | null;
  /** A multi-angle job's view (an id of PRODUCT_VIEWS); null for any other job. */
  view: string | null;
  /** A breed swap or name swap job's breed (one of DOG_BREEDS); null for any other job. */
  breed: string | null;
  /** A pet portrait job's style (an id of PET_STYLES), a mockup pack job's product (an id of MOCKUP_PRODUCTS), a name swap job's name; null for any other job. */
  style: string | null;
  product: string | null;
  name: string | null;
  /** A pose generator job's pose (a value of POSES), the member's own words for it, or the pose photo (an asset id) it copied; null for any other job. */
  pose: string | null;
  poseText: string | null;
  poseRef: string | null;
  /** A pose generator result's face likeness to its model photo, set by the worker (the cosine of two faces, 2 decimals), or why there is none; null for any other job and while it is not scored. */
  faceMatch: { score: number } | { noFace: 'model' | 'result' } | null;
  /** The product check of a succeeded image result (lib/qc.ts); null when it was not checked. */
  qc: QcView | null;
  /** A product recolor or video edit job's colour (#RRGGBB) and a listing set job's shot (an id of LISTING_SHOTS); null for any other job. */
  color: string | null;
  shot: string | null;
  /** An angle grid job's grid (an id of ANGLE_GRIDS); null for any other job. */
  grid: string | null;
  /** A video edit job's backdrop (a value of EDIT_BACKGROUNDS); null for any other job. */
  background: string | null;
  /** The id every job of one Run of a batch app shares (BATCH_FEATURES); null for any other job. */
  batch: string | null;
  favorite: boolean;
  /** The job's estimate in USD (4 decimals), which a retry costs again; null for a job without one. */
  estimateUsd: string | null;
  /** True once the ledger closed the job at $0 (a failure the provider did not bill, or a cancel): the member was not charged. */
  unbilled: boolean;
  /** A storyboard's seamless video (its model lists 'storyboard'): the jobs API refuses its retry and rerun, so History links to the board (`batch`) instead. */
  seamless: boolean;
}

export interface Clip {
  id: string;
  /** `system`: a system account made it, set only while an Admin shows those (`?system=1`). */
  creator: { id: string; name: string; system?: boolean };
  createdAt: string;
  modelId: string;
  modelLabel: string;
  ratio: string;
  durationSec: number;
  /** The clip's own length to 0.1 s once the worker recorded it (null before); durationSec is the length asked. */
  lengthSec?: number | null;
  feature: string;
  /** The product check of an image result (lib/qc.ts); null when it was not checked. */
  qc: QcView | null;
  mediaType: 'video' | 'image';
  resolution: string | null;
  isMock: boolean;
  /** The output asset: the video, or the image when `mediaType` is 'image'. */
  videoAssetId: string;
  posterAssetId: string | null;
  storeId: string | null;
  /** The store's name when there is one the viewer may see. */
  storeName: string | null;
  /** What the clip cost; null outside the company workspace, which alone sees spend. */
  costUsd: string | null;
  costFinal: boolean;
  /** `featured`: a Pass shown first on Explore. */
  verdict: { verdict: 'pass' | 'fail'; fault: string | null; featured: boolean; markedBy: string } | null;
  /** In the caller's own favourites. */
  favorite: boolean;
  /** The caller's own boards holding it; set by GET /api/library only. */
  boardIds?: string[];
  /** On its page's Examples tab, put there by an Admin. */
  example: boolean;
  /** The product an Admin tagged it with on that tab (a key of lib/product-types.ts), else null. */
  productType: string | null;
  /** The creator's own words (a free prompt on Create video or Image Generation), else null. */
  prompt: string | null;
  canEdit: boolean;
  /** The caller made it (`canEdit` is also true for an Admin): only then can it be run again. */
  mine: boolean;
  downloadName: string;
}
