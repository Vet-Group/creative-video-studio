// The storyboard video app: an LLM writes 3 to 5 scenes from the seller's idea; each scene becomes one image job, then one clip
// job animated from that image, and the worker joins the clips into one MP4 (apps/worker/src/storyboard.ts). This file holds the pure parts: the
// writer's prompt and parser, the scene image prompt, the default clip model, and the one read of each scene's effective clip the web and the worker share.
import { type Chat, CJK, unfence } from './analysis/translate';
import type { Queryable } from './ledger';
import { ALWAYS_AUDIO, AUDIO_USD_PER_SECOND, type ModelConfig, PROMPT_CEILING, type Ratio, usdPerSecondFor } from './models';
import { startsOnImage } from './providers/fal';

export const STORYBOARD_MIN_SCENES = 3;
export const STORYBOARD_MAX_SCENES = 5;
export const STORYBOARD_IDEA_MAX = 500;
export const STORYBOARD_VI_MAX = 200;
/** The longest image or motion prompt kept from the writer; the render checks each against its model's own limit. */
export const STORYBOARD_PROMPT_MAX = 1000;
/** The longest cast line kept from the writer: with the image prompt, STORYBOARD_KEEP and STORYBOARD_ANCHOR it stays under an image model's usual 2000 characters. */
export const STORYBOARD_CAST_MAX = 400;
/** Image jobs per scene after its first (redo, re-image after a rewrite, retry of a failed image). */
export const STORYBOARD_MAX_REDOS = 3;
/** Scene writes (whole board or one scene) a member may make per ICT day, counted from the `llm:storyboard:%` ledger rows. */
export const STORYBOARD_WRITES_PER_DAY = 30;
/** The clip length the app asks for: each model's supported duration nearest this. */
export const STORYBOARD_TARGET_SECONDS = 5;

/** The seamless video's seconds per scene (owner decision 2026-12-01): one Kling 4.0 job of 3 s a scene instead of a clip per scene joined. */
export const STORYBOARD_SEAMLESS_SCENE_SEC = 3;

/** The seamless video's prompt: each scene's motion on one line, in scene order (fal.ts sends each line as one shot), each cut so the whole fits in PROMPT_CEILING. */
export const seamlessPrompt = (motions: string[]): string =>
  motions.map((m) => m.replace(/\s+/g, ' ').trim().slice(0, Math.floor((PROMPT_CEILING - motions.length + 1) / motions.length))).join('\n');

/** Appended by code to every scene image prompt, so the writer cannot drop it. Not PRODUCT_KEEP, which says "No faces". */
export const STORYBOARD_KEEP =
  'Keep the product exactly as in the reference photo: the same shape, colours, print and text; a plain product stays plain. If a person appears, keep their natural body proportions. Add no text, captions or logos.';

/** Appended to the image prompt of scenes 2..N sent with scene 1's still as their second image, so every scene shows the same person and setting. */
export const STORYBOARD_ANCHOR = 'The same person, other clothes and setting as in image 2; the product exactly as in image 1, the product photo, even where it looks different in image 2.';

/** What the writer answers per scene: the seller's Vietnamese reading, the English image prompt and the English motion prompt. */
export interface StoryboardSceneText {
  vi: string;
  image: string;
  motion: string;
}

/** One scene as the board keeps it (storyboards.scenes). Job states are always read from `jobs`. */
export interface StoryboardScene extends StoryboardSceneText {
  key: string;
  /**
   * The board's cast line from the writer (who appears and the setting style they share, or '' with no person). Every scene holds the same line, as storyboards has
   * no board-level jsonb for it, so each scene's image prompt carries it.
   */
  cast?: string;
  /** The first stills began with scene 1 alone: this scene's first image is made once scene 1's still succeeded (apps/web images route and StoryboardApp). */
  waiting?: boolean;
  /** The image no longer matches a rewritten prompt. */
  stale?: boolean;
  imageJobId?: string;
  redos: number;
  clipJobId?: string;
  /** The image and clip jobs this scene's newer ones replaced (a redo, a fresh clip), kept so the board can show what each scene cost (apps/web lib/storyboard.ts). */
  pastJobIds?: string[];
  /** When a route began making this scene's image or clip job (ISO time), until it stores the job's id: another request for the scene waits (apps/web lib/storyboard.ts). */
  submitting?: string;
}

export interface StoryboardInput {
  idea: string;
  aspect: string;
  /** Each clip's length. */
  seconds: number;
  /** The shelf product's name, or null for "the product". */
  product: string | null;
}

const RULES =
  'You write a short storyboard for a product video for social media. Each scene becomes one still image, made by an image model from the seller\'s product photo, ' +
  'then one clip animated from that still. The scenes play one after another: open with a hook, show the product in use or its benefit, end on the product. ' +
  'Per scene give "vi": one or two plain Vietnamese sentences (at most 200 characters) telling the seller what the scene shows; ' +
  '"image": an English prompt for the still (setting, people if any, framing, lighting) that names the product generically, never describing its colours, print or text, which the photo carries; ' +
  '"motion": one short English paragraph on how the camera and the subject move during the clip, with no cuts. ' +
  'In each clip the motion begins a moment after the start and settles before the end, so the cuts between scenes land on calm frames. ' +
  'Nothing is swapped within a scene: the props, the clothes and the product stay the same from start to end. Each scene has one clear camera move. ' +
  'No on-screen text, captions, logos or brand names. Never write Chinese or Japanese.';

const WRITE_SYSTEM =
  `${RULES} Also give one "cast" for the whole board: one English line on whoever appears across the scenes (age range, gender, hair, and the outfit apart from the product, with no coat, jacket or other layer over it so the product stays in full view) ` +
  'and the setting style they share, so every still shows the same people in the same kind of place; an empty string when no person appears. ' +
  `You get a JSON object {"idea","aspect","seconds","product"}. Reply with only a JSON object {"cast","scenes":[{"vi","image","motion"}]} of ${STORYBOARD_MIN_SCENES} to ${STORYBOARD_MAX_SCENES} scenes.`;

const REWRITE_SYSTEM = `${RULES} You get a JSON object {"idea","aspect","seconds","product","cast","scenes","rewrite"}: rewrite only the scene at index "rewrite" (0-based) so it fits between its neighbours, with the people and setting of "cast". Reply with only a JSON object {"scenes":[{"vi","image","motion"}]} holding that one scene.`;

const MAX_TOKENS = 2000;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The writer's answer as scene texts; throws when it is not JSON, has another number of scenes than `min`..`max`, an empty field or Chinese/Japanese script. */
export function parseStoryboard(text: string, min = STORYBOARD_MIN_SCENES, max = STORYBOARD_MAX_SCENES): StoryboardSceneText[] {
  let v: { scenes?: unknown };
  try {
    v = JSON.parse(unfence(text));
  } catch {
    throw new Error('storyboard: the answer is not JSON');
  }
  if (!Array.isArray(v?.scenes)) throw new Error('storyboard: the answer has no scenes');
  if (v.scenes.length < min || v.scenes.length > max) throw new Error(`storyboard: ${v.scenes.length} scenes, expected ${min === max ? min : `${min} to ${max}`}`);
  const scenes = v.scenes.map((s: { vi?: unknown; image?: unknown; motion?: unknown }) => ({
    vi: str(s?.vi).slice(0, STORYBOARD_VI_MAX),
    image: str(s?.image).slice(0, STORYBOARD_PROMPT_MAX),
    motion: str(s?.motion).slice(0, STORYBOARD_PROMPT_MAX),
  }));
  if (scenes.some((s) => !s.vi || !s.image || !s.motion)) throw new Error('storyboard: a scene has an empty field');
  if (CJK.test(scenes.map((s) => `${s.vi}\n${s.image}\n${s.motion}`).join('\n'))) throw new Error('storyboard: the answer is not Vietnamese and English');
  return scenes;
}

/** The writer's cast line, or '' when it gives none or writes Chinese or Japanese; read once parseStoryboard accepted the same answer. */
export function parseCast(text: string): string {
  const cast = str((JSON.parse(unfence(text)) as { cast?: unknown } | null)?.cast).slice(0, STORYBOARD_CAST_MAX);
  return CJK.test(cast) ? '' : cast;
}

const userJson = (input: StoryboardInput, extra: object = {}) =>
  JSON.stringify({ idea: input.idea, aspect: input.aspect, seconds: input.seconds, product: input.product ?? 'the product', ...extra });

/** A whole new board: fresh scene keys, no images or clips yet. Throws on a bad answer (the chat's cost is the caller's to book either way). */
export async function writeStoryboard(input: StoryboardInput, chat: Chat): Promise<StoryboardScene[]> {
  const { text } = await chat(WRITE_SYSTEM, userJson(input), MAX_TOKENS);
  const scenes = parseStoryboard(text);
  const cast = parseCast(text);
  return scenes.map((s) => ({ ...s, key: crypto.randomUUID().slice(0, 8), cast, redos: 0 }));
}

/** The board with scene `index` rewritten: it keeps its key, jobs and redo count, and an image made from the old prompt is marked stale. */
export async function rewriteScene(input: StoryboardInput, scenes: StoryboardScene[], index: number, chat: Chat): Promise<StoryboardScene[]> {
  if (!scenes[index]) throw new Error(`storyboard: no scene ${index}`);
  const current = scenes.map(({ vi, image, motion }) => ({ vi, image, motion }));
  const { text } = await chat(REWRITE_SYSTEM, userJson(input, { cast: scenes[index]!.cast ?? '', scenes: current, rewrite: index }), MAX_TOKENS);
  const [next] = parseStoryboard(text, 1, 1);
  return scenes.map((s, i) => (i === index ? { ...s, ...next!, ...(s.imageJobId ? { stale: true } : {}) } : s));
}

/** The prompt a scene's image job is sent with: its image prompt, the board's cast line, the keep rule and, when scene 1's still goes with it as image 2, the anchor line. */
export const storyboardImagePrompt = (scene: Pick<StoryboardScene, 'image' | 'cast'>, anchored = false): string =>
  [scene.image.trim(), scene.cast?.trim(), STORYBOARD_KEEP, anchored && STORYBOARD_ANCHOR].filter(Boolean).join(' ');

/** The supported duration nearest `target`, ties to the longer; undefined when there is none. */
export function nearestDuration(durations: readonly number[], target = STORYBOARD_TARGET_SECONDS): number | undefined {
  let best: number | undefined;
  for (const d of durations) {
    if (best === undefined || Math.abs(d - target) < Math.abs(best - target) || (Math.abs(d - target) === Math.abs(best - target) && d > best)) best = d;
  }
  return best;
}

/** A video model row as the default needs it (model_configs, enabled rows only). */
export type StoryboardModelRow = Pick<ModelConfig, 'id' | 'provider' | 'endpoint' | 'ratios' | 'durationsSec' | 'maxImages'> & { usdPerSecond: number | string };

const makesSound = (endpoint: string) => ALWAYS_AUDIO.has(endpoint) || Object.hasOwn(AUDIO_USD_PER_SECOND, endpoint);

/**
 * The model a new board of an aspect starts on when it can (owner pick 2026-12-01: the 16:9 smoke on Veo 3.1 Lite kept the product and the same person
 * across scenes at 720p, against MiniMax Reference 480p's cheaper clips). It must still pass every rule below, so a disabled or locked row falls back.
 */
export const PREFERRED_VIDEO_MODEL: Partial<Record<Ratio, string>> = { '16:9': 'veo-3.1-lite' };

/**
 * The clip model a new board starts on, from the enabled video rows: the aspect's PREFERRED_VIDEO_MODEL when it is among them, else the cheapest per clip,
 * with sound priced in, of the rows that take an image, offer `aspect` and make sound, skipping a row `locked` says cannot take the clip now (the web passes
 * its fal credit gate, as offeredNow does); with none, the cheapest row that takes an image and offers `aspect`, silent or not. Undefined when no row offers
 * the aspect.
 */
export function defaultVideoModel<T extends StoryboardModelRow>(rows: readonly T[], aspect: Ratio, locked: (row: T, estimateUsd: string) => boolean = () => false): T | undefined {
  const offering = rows.flatMap((m) => {
    const seconds = nearestDuration(m.durationsSec);
    return m.maxImages >= 1 && m.ratios.includes(aspect) && seconds !== undefined ? [{ m, seconds }] : [];
  });
  const cheapest = (list: { m: T; usd: number }[]) => list.sort((a, b) => a.usd - b.usd)[0]?.m;
  const sound = offering.flatMap(({ m, seconds }) => {
    const usd = Number(usdPerSecondFor(m, 'on') ?? Number.NaN) * seconds;
    return makesSound(m.endpoint) && Number.isFinite(usd) && !locked(m, usd.toFixed(4)) ? [{ m, usd }] : [];
  });
  return sound.find(({ m }) => m.id === PREFERRED_VIDEO_MODEL[aspect])?.m ?? cheapest(sound) ?? cheapest(offering.map(({ m, seconds }) => ({ m, usd: Number(m.usdPerSecond) * seconds })));
}

/** A scene's effective clip: the newest job of the board's clip batch whose retry_of chain reaches the scene's `clipJobId` (a History retry is adopted, a rerun is not). */
export interface EffectiveClip {
  key: string;
  jobId: string;
  status: string;
  outputAssetId: string | null;
  /** Deleted or purged. */
  gone: boolean;
  /** Sent with an end frame (`params.endAssetId`): it ends on the next scene's still, so the join after it is a cut (apps/worker/src/storyboard.ts). */
  endFrame: boolean;
  /** Its model starts the clip on the scene's still (startsOnImage; a reference model such as a BytePlus twin does not): only then is the join before it a cut. */
  startsOnImage: boolean;
}

/** Each scene's effective clip, in scene order; undefined for a scene with no clip job. */
export async function effectiveClips(q: Queryable, id: string): Promise<{ scenes: StoryboardScene[]; clips: (EffectiveClip | undefined)[] }> {
  const scenes = ((await q.query(`select scenes from storyboards where id = $1`, [id])).rows[0]?.scenes ?? []) as StoryboardScene[];
  const { rows } = await q.query(
    `with recursive chain(key, id) as (
       select e->>'key', e->>'clipJobId' from jsonb_array_elements($2::jsonb) e where e->>'clipJobId' is not null
       union all
       select c.key, j.id from chain c join jobs j on j.retry_of = c.id and j.params->>'batch' = $1
     )
     select distinct on (c.key) c.key, j.id as job_id, j.status, j.output_asset_id, (j.deleted_at is not null or j.purged_at is not null) as gone,
            j.params ? 'endAssetId' as end_frame, m.endpoint
       from chain c join jobs j on j.id = c.id join model_configs m on m.id = j.model
      order by c.key, j.created_at desc, j.id`,
    [id, JSON.stringify(scenes)],
  );
  const byKey = new Map(
    rows.map((r) => [
      r.key as string,
      { key: r.key, jobId: r.job_id, status: r.status, outputAssetId: r.output_asset_id, gone: r.gone, endFrame: r.end_frame, startsOnImage: startsOnImage(r.endpoint) } as EffectiveClip,
    ]),
  );
  return { scenes, clips: scenes.map((s) => byKey.get(s.key)) };
}

/** A clip the join can use: succeeded, with its output, and neither deleted nor purged. */
export const clipReady = (c: EffectiveClip | undefined): c is EffectiveClip => c?.status === 'succeeded' && !!c.outputAssetId && !c.gone;
