// The product check of an image result: one vision LLM call compares the member's product photo(s) with the result and says whether the product
// itself changed. Best effort and conservative: an unsure answer passes, and only the issue types a feature is judged on can flag it.
import { ENHANCE_URL } from './enhance';
import { PRODUCT_VIEWS } from './models';
import { sendJson, timeout, type Fetch } from './providers/http';

/** The image features the check knows how to judge; CVS_QC_FEATURES picks which of them are checked. `storyboard` is the storyboard app's scene stills (image jobs of a board's image batch), checked apart from `image`. */
export const QC_FEATURES = ['listing_set', 'mockup_pack', 'product_recolor', 'background_changer', 'multi_angle', 'image', 'try_on', 'storyboard'] as const;
export type QcFeature = (typeof QC_FEATURES)[number];

export const QC_ISSUES = ['color', 'print', 'shape', 'missing', 'duplicated'] as const;
export type QcIssue = (typeof QC_ISSUES)[number];

/** The FAULTS ids of apps/web/src/lib/faults.ts an issue is shown as, so a flag reads like a Fail verdict. */
export const ISSUE_FAULT = { color: 'off_colour', print: 'print_changed', shape: 'deformed', missing: 'deformed', duplicated: 'deformed' } as const satisfies Record<QcIssue, string>;
export type QcFault = (typeof ISSUE_FAULT)[QcIssue];

/** jobs.qc (migration 0132). `issues` holds the model's notes for the Admin and debugging; it never reaches a page. Null on the row means the job was not checked. */
export interface JobQc {
  status: 'pending' | 'ok' | 'flagged' | 'error';
  pendingAt: string;
  reasons?: QcFault[];
  issues?: { type: QcIssue; note: string }[];
  model?: string;
  costUsd?: number | null;
  checkedAt?: string;
}

/** What the check knows of a job: its feature, its params, and for the mockup pack whether the member gave a blank product photo (the second input). */
export interface QcInput {
  feature: QcFeature;
  params: Record<string, string>;
  blank?: boolean;
}

/** The views of the multi-angle app whose print still faces the camera; on every other view the print is turned away or foreshortened, so it is not judged. */
const PRINT_VIEWS = ['three-quarter-left', 'three-quarter-right'];

export const QC_SYSTEM =
  'You compare product photos. The first image(s) show the original product; the last image is a generated result that must show that same product. ' +
  'Decide only whether the product itself was changed. Count a difference only when it is obvious at a glance: a clearly different colour, a print, text or logo ' +
  'that is changed, missing or misspelled, a different shape or product type, the product missing, or the product shown more than once. Light, shadow, angle, scale, ' +
  'crop, folds, reflections, background, props and slight blur of fine print never count. When you are not sure, answer "unsure". ' +
  'Reply with JSON only, no code fence: {"verdict":"same"|"changed"|"unsure","issues":[{"type":"color"|"print"|"shape"|"missing"|"duplicated","note":"a few words"}]}. ' +
  'Issues are empty unless the verdict is "changed".';

/** The issue types a feature is not judged on: a recolor's intended colour change is handled by its prompt, the print on a turned-away view and the colour of a mockup without a blank are not judged. */
function ignored(i: QcInput): QcIssue[] {
  if (i.feature === 'multi_angle' && !PRINT_VIEWS.includes(i.params.view ?? '')) return ['print'];
  if (i.feature === 'mockup_pack' && !i.blank) return ['color'];
  // A scene may show the product twice (worn and on a rail); only a changed or missing product is a fault there.
  if (i.feature === 'storyboard') return ['duplicated'];
  return [];
}

/** The user turn of the call: what the images are, what must be kept and what is not judged, by feature. A param goes into it only in the shape the jobs API keeps it (no free text). */
/** A result shows the product from one angle: a print, text or detail on a side it does not show is hidden, not missing (try-on's back prints were flagged on front views). */
export const VISIBLE_SIDES =
  ' Judge only the sides visible in the result: never report a print, text or detail on a side the result does not show. Report "print" only when text or graphics visible in both images differ.';

export function qcPrompt(i: QcInput): string {
  const result = 'The last image is the result.';
  const color = /^#[0-9a-f]{6}$/i.test(i.params.color ?? '') ? i.params.color : undefined;
  const view = PRODUCT_VIEWS.some((v) => v.id === i.params.view) ? i.params.view : undefined;
  // A MOCKUP_PRODUCTS id (apps/web/src/lib/apps.ts, which core cannot import): lower-case words joined by hyphens.
  const product = /^[a-z]+(?:-[a-z]+)*$/.test(i.params.product ?? '') ? i.params.product!.replace(/-/g, ' ') : undefined;
  switch (i.feature) {
    case 'listing_set':
    case 'image':
      return `The first image is the product. ${result} The product must keep its colour, print and text, and shape, and appear once. Scene, props, light, angle and crop are not judged.${VISIBLE_SIDES}`;
    case 'background_changer':
      return `The first image is the product. ${result} The product must keep its colour, print and text, and shape, and still be there. Only the background and light were meant to change; they are not judged.`;
    case 'product_recolor':
      return `The first image is the product. ${result} The product was meant to change colour to ${color ? `${color} (hex)` : 'a new colour'}; that change is intended. Report "color" only when the result is clearly not that colour. The print and text, the shape, and a single product must be kept.`;
    case 'multi_angle': {
      const print = PRINT_VIEWS.includes(i.params.view ?? '');
      return `The first image is the product. ${result} It shows the product from another angle (${view ?? 'another view'}). The product must keep its colour, material and silhouette, and appear once.${print ? ' Its print and text must be kept.' : ' The print and text are not judged on this view.'} Angle and background are not judged.${VISIBLE_SIDES}`;
    }
    case 'mockup_pack':
      return i.blank
        ? `The first image is a design; the second is a blank product. ${result} The result must show that same product type and colour as the blank, with the design on it, unaltered and not duplicated. The scene is not judged.`
        : `The first image is a design. ${result} The result must show a ${product ?? 'product'} with the design on it, unaltered and not duplicated. The product colour and the scene are not judged.`;
    case 'try_on':
      return (
        `The first image(s) are garments. ${result} It shows a person wearing them, from one angle. Judge only the garments visibly worn in the result. ` +
        'A garment photo may show several items: judge only the items that appear in the result and never report an item left out. ' +
        'Hats, caps, glasses, jewellery and other accessories not in the garment photos come from the model photo and are not issues. ' +
        `Each worn garment must keep its colour, print or pattern, and type. The person, pose, background and drape are not judged.${VISIBLE_SIDES}`
      );
    case 'storyboard':
      return (
        `The first image is the product. ${result} It is a scene of a video ad that must show that product, often worn or held by a person. ` +
        'The product may be at an angle, partly out of frame, folded, or partly covered by a hand, an arm, hair, a bag or another garment: none of that is an issue. ' +
        'Judge only the parts of the product visible in the result. Report only: a clearly different colour; a print, text, logo or graphic that was added where the product is plain, ' +
        'or that is removed or changed; a different garment type or shape (for example a hoodie for a sweatshirt, or short sleeves for long ones); or the product not in the scene at all. ' +
        'A print on a side the product photo does not show is not judged. The person, pose, setting, light, other clothes and accessories are not judged.'
      );
  }
}

const unfence = (answer: string): string => answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1');

/** The JSON object of an answer: the whole answer, the inside of a code fence, or the outermost braces among some prose. */
function objectOf(answer: string): unknown {
  const text = unfence(answer);
  const start = text.indexOf('{');
  for (const candidate of [text, text.slice(start, text.lastIndexOf('}') + 1)]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next reading.
    }
  }
  throw new Error('qc: the answer is not JSON');
}

/** An object with its keys in lower case (the model sometimes writes "Verdict"), else null. */
const lowerKeys = (o: unknown): Record<string, unknown> | null =>
  o !== null && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v])) : null;
const word = (v: unknown): unknown => (typeof v === 'string' ? v.trim().toLowerCase() : v);

/**
 * The verdict of an answer (possibly fenced, after some prose, or with keys in another case): `flagged` with its FAULTS reasons (at most 3, deduplicated) only when the
 * product changed in a way this feature is judged on, else `ok`. A verdict of no change may leave its issues out or null. Any other shape throws.
 */
export function parseQc(answer: string, i: QcInput): Pick<JobQc, 'status' | 'reasons' | 'issues'> {
  const v = lowerKeys(objectOf(answer));
  const verdict = word(v?.verdict);
  if (!v || !['same', 'changed', 'unsure'].includes(verdict as string)) throw new Error('qc: no verdict in the answer');
  const list = v.issues ?? (verdict === 'changed' ? undefined : []);
  if (!Array.isArray(list)) throw new Error('qc: no issues list in the answer');
  const issues = list.map((raw: unknown) => {
    const o = lowerKeys(raw);
    const type = word(o?.type);
    if (!QC_ISSUES.includes(type as QcIssue)) throw new Error(`qc: unknown issue type ${String(type)}`);
    return { type: type as QcIssue, note: typeof o!.note === 'string' ? o!.note.slice(0, 200) : '' };
  });
  const skip = ignored(i);
  const counted = verdict === 'changed' ? issues.filter((x) => !skip.includes(x.type)) : [];
  if (counted.length === 0) return { status: 'ok', issues };
  return { status: 'flagged', reasons: [...new Set(counted.map((x) => ISSUE_FAULT[x.type]))].slice(0, 3), issues };
}

export interface QcCall {
  costUsd: number | null;
  provider: string;
  model: string;
}

/** A check that failed after the call answered (an unreadable answer): `call` is what it cost, which the provider billed all the same; `answer` is the model's raw text, for calibration. */
export class PaidQcError extends Error {
  constructor(
    cause: unknown,
    readonly call: QcCall,
    readonly answer = '',
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** One check: the product photo(s) and the result as data URLs in (and the product photos' file names, which only the e2e stand-in reads), the verdict and the call's cost out. */
export type QcChecker = (input: QcInput, products: string[], output: string, names: string[]) => Promise<Pick<JobQc, 'status' | 'reasons' | 'issues'> & QcCall>;

/** The longest a check waits for its answer. */
export const QC_TIMEOUT_MS = 45_000;

/** The check on fal's OpenRouter vision endpoint, the one Marketing Studio's stills go to (createFalSuggester); the product(s) first, then the result. */
/** The check's vision model on fal's OpenRouter. ENHANCE_MODEL (gemini-2.5-flash) is no longer served there, and gemini-3.5-flash refuses calls without reasoning (both checked 2026-12-01). */
export const QC_MODEL = 'google/gemini-3-flash-preview';

export function createFalChecker({ apiKey, fetch: f = fetch, model = QC_MODEL }: { apiKey: string; fetch?: Fetch; model?: string }): QcChecker {
  return async (input, products, output) => {
    const out = (await sendJson(f, 'fal qc', `${ENHANCE_URL}/vision`, {
      method: 'POST',
      headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, system_prompt: QC_SYSTEM, prompt: qcPrompt(input), temperature: 0, max_tokens: 300, image_urls: [...products, output] }),
      signal: timeout(QC_TIMEOUT_MS),
    })) as { output?: unknown; error?: unknown; usage?: { cost?: unknown } };
    if (out.error) throw new Error(`fal qc: ${String(out.error)}`);
    const cost = Number(out.usage?.cost);
    const call = { costUsd: Number.isFinite(cost) ? cost : null, provider: 'fal', model };
    const answer = typeof out.output === 'string' ? out.output : '';
    try {
      return { ...parseQc(answer, input), ...call };
    } catch (e) {
      throw new PaidQcError(e, call, answer || JSON.stringify(out.output ?? null));
    }
  };
}
