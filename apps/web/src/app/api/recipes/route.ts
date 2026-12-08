import { FEATURE_PROMPTS, PRODUCT_VIEWS } from '@cvs/core/models';
import { ANGLE_GRIDS, APPS, DOG_BREEDS, HOOK_EFFECTS, itemPrompt, LISTING_SHOTS, MAX_NAME, MAX_POSE_TEXT, MOCKUP_PRODUCTS, PET_STYLES, POSE_BACKGROUNDS, RECOLOR_COLORS, stockGroups } from '@/lib/apps';
import { FASHION_OPTIONS, fashionModelPrompt, mentionsMinor, MINOR_REASON, parseFashionTraits } from '@/lib/fashion-model';
import { advancedPrompt, ENDINGS, HOOKS, LOCATIONS, marketingPrompt, MAX_HIGHLIGHTS, reviewPrompt, unboxingPrompt } from '@/lib/marketing';
import { guard } from '@/lib/session';
import { listSamples } from '@/lib/samples';
import { POSES } from '@/lib/try-on-stock';

// For a client that is not one of the pages (the ERP module): the options each app offers and the exact prompt POST /api/jobs holds an app's job to,
// built by the same functions the pages use, so the two cannot drift. Both are reads: nothing is stored, nothing is charged.

const bad = (error: string) => Response.json({ error }, { status: 400 });
const pick = <T extends Record<string, unknown>>(rows: readonly T[], id: keyof T, label: keyof T) => rows.map((r) => ({ id: String(r[id]), label: String(r[label]) }));

/**
 * The apps with their input slots, and every option list an app's Run picks from (labels only: the English prompt words stay here).
 * With `?spec=` (JSON, see `prompt` below) it answers the prompt of one job instead. A GET, so a personal token reads it without a confirm.
 */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const query = new URL(request.url).searchParams;
  if (query.get('stock') === 'background') {
    const slot = APPS.find((app) => app.feature === 'background_changer')?.slots[1];
    const have = new Set((await listSamples()).map((sample) => sample.name));
    return Response.json({ groups: slot ? stockGroups(slot, have) : [] });
  }
  const spec = query.get('spec');
  if (spec !== null) {
    let body: Body | null = null;
    try {
      body = JSON.parse(spec) as Body;
    } catch {
      // not JSON: refused in prompt()
    }
    return prompt(body);
  }
  const fashion = Object.fromEntries(Object.entries(FASHION_OPTIONS).map(([k, v]) => [k, pick(v as { id: string; label: string }[], 'id', 'label')]));
  return Response.json({
    apps: APPS.filter((a) => !a.soon).map((a) => ({ feature: a.feature, name: a.name, description: a.description, prompt: a.prompt ?? null, fixedRatio: a.fixedRatio ?? null, slots: a.slots.map((s) => ({ label: s.label, optional: !!s.optional, many: !!s.many, mask: !!s.mask })), defaultPrompt: Object.hasOwn(FEATURE_PROMPTS, a.feature) })),
    options: {
      views: PRODUCT_VIEWS.map((v) => ({ id: v.id, label: v.id })),
      breeds: DOG_BREEDS.map((b) => ({ id: b, label: b })),
      styles: pick(PET_STYLES, 'id', 'label'),
      products: pick(MOCKUP_PRODUCTS, 'id', 'label'),
      poses: pick(POSES, 'value', 'label'),
      poseBackgrounds: pick(POSE_BACKGROUNDS, 'value', 'label'),
      colors: pick(RECOLOR_COLORS, 'hex', 'label'),
      shots: pick(LISTING_SHOTS, 'id', 'label'),
      grids: ANGLE_GRIDS.map((x) => ({ id: x.id, label: x.label, ratio: x.ratio })),
      effects: HOOK_EFFECTS.map((e) => ({ id: e.id, label: e.label })),
      hooks: pick(HOOKS, 'id', 'name'),
      locations: pick(LOCATIONS, 'id', 'name'),
      endings: ENDINGS.map((e) => ({ id: e.phrase, label: e.name })),
      fashion,
    },
    limits: { maxName: MAX_NAME, maxPoseText: MAX_POSE_TEXT, maxHighlights: MAX_HIGHLIGHTS },
  });
}

type Body = { feature?: unknown; params?: unknown; blank?: unknown; modelId?: unknown; marketing?: unknown };
type Market = { format?: string; brief?: string; hook?: string; location?: string; ending?: string; audio?: boolean; ratio?: string; images?: number; video?: boolean; script?: string; highlights?: string[]; model?: boolean; packaging?: boolean };

/**
 * The prompt of one job (`?spec=`): `{ feature, params, blank?, modelId? }` for an app that writes its own (itemPrompt) or the AI model generator (`params.traits`);
 * `{ feature: 'marketing', marketing: { format, brief, hook, location, ending, audio, ratio, images, video, script, highlights, model, packaging } }` for Marketing Studio.
 * Answers `{ prompt }`, null for an app that takes the member's own words or its default.
 */
function prompt(body: Body | null): Response {
  if (!body || typeof body.feature !== 'string') return bad('feature is required');
  const params = (body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params : {}) as Record<string, string>;
  if (body.feature === 'fashion_model') {
    let traits: ReturnType<typeof parseFashionTraits> = null;
    try {
      traits = parseFashionTraits(JSON.parse(params.traits ?? 'null'));
    } catch {
      // not JSON: refused below
    }
    if (!traits) return bad('params.traits must be the traits of the model, as JSON');
    if (mentionsMinor(traits.extra)) return bad(MINOR_REASON);
    return Response.json({ prompt: fashionModelPrompt(traits), traits: JSON.stringify(traits) });
  }
  if (body.feature === 'marketing') {
    const m = (body.marketing && typeof body.marketing === 'object' ? body.marketing : {}) as Market;
    const parts = { hook: m.hook ?? null, location: m.location ?? null, ending: m.ending ?? null, audio: !!m.audio, ratio: m.ratio ?? null, prompt: m.brief ?? null };
    const prompt =
      m.format === 'advanced'
        ? advancedPrompt({ brief: m.brief ?? '', images: Number(m.images ?? 0), video: !!m.video, hook: m.hook, location: m.location, script: m.script, ending: m.ending, audio: !!m.audio })
        : m.format === 'review'
          ? reviewPrompt({ ...parts, highlights: m.highlights ?? [], script: m.script })
          : m.format === 'unboxing'
            ? unboxingPrompt({ ...parts, model: !!m.model, packaging: !!m.packaging })
            : marketingPrompt(parts);
    return Response.json({ prompt });
  }
  const prompt = itemPrompt(body.feature, params, body.blank === true, typeof body.modelId === 'string' ? body.modelId : '');
  return Response.json({ prompt: prompt ?? null });
}
