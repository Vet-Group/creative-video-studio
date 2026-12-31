import { callsPerJob, EXTRA_INPUT_IMAGE_USD, imagePricesFor, promptLimit, QUALITY_PRICES, SEAMLESS_RESOLUTIONS, textToImage } from '@cvs/core/models';
import { COMPANY_WORKSPACE_ID, FEATURES } from '@cvs/db';
import { pool } from '@/lib/auth';
import { modelStats, rank, runTimes, scoreOf } from '@/lib/model-scores';
import { onePerPair, vertexOnCredits } from '@/lib/model-twins';
import { falBalance, falCreditUsd } from '@/lib/provider-credit';
import { guard } from '@/lib/session';

/**
 * The model picker of an image page (`?feature=try_on` or `?feature=image`, or any feature other than video and marketing): the enabled image models that
 * list the feature, with their ratios, resolutions (the keys of `image_prices`), the price of one image per resolution as a 4-decimal string (times the two a seamless pattern job is priced at, callsPerJob, at 1K or 2K only: SEAMLESS_RESOLUTIONS, as for the angle grid, which is priced as one image), and
 * `extraImageUsd` (what each input image after the first adds to those prices), `maxImages`, `maxPromptChars` (the model's prompt limit under the ceiling), `textToImage` (it takes a job with no input image), `thinking` (its thinking levels, the first the default; empty for none), `qualityPrices` (quality to its prices, where a quality has its own), `thinkingPrices` (level to the prices at that level, as `prices` is at the default level; empty for none) and `isNew` (added in the last 14 days). A mock model prices every resolution at 0, as its jobs book 0 USD. Each model carries its recommendation score for this feature
 * (lib/model-scores.ts) and its usual run time `typicalSec` (runTimes; null with too few runs), and the best (the cheaper on a tie) is flagged `recommended` unless all score the same; for `?feature=image` (Create Image) while the active Vertex
 * account runs on credits alone (vertexOnCredits), the best Vertex model is flagged instead, whatever the others score. `creditUsd` is what the model's provider can still
 * spend (lib/provider-credit.ts; fal only, null otherwise): the picker locks a model whose price at the chosen resolution is over it. Of a pair of duplicate models (`twin_of`, migration 0075) one is listed:
 * the cheaper, or the dearer in its place while the cheaper cannot serve (lib/model-twins.ts). Members and Admins. The balance is the company's figure:
 * outside the company workspace `creditUsd` is null (the jobs route still refuses a Run it cannot pay).
 */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const company = g.workspaceId === COMPANY_WORKSPACE_ID;
  const feature = new URL(request.url).searchParams.get('feature');
  if (feature === null || !(FEATURES as readonly string[]).includes(feature) || feature === 'video' || feature === 'marketing') {
    return Response.json({ error: 'feature must be an image feature such as try_on or image' }, { status: 400 });
  }
  const fal = await falBalance({ picker: true });
  const [{ rows }, stats, falCredit, times] = await Promise.all([
    pool.query(
      `select id, label, provider, endpoint, ratios, thinking_levels, max_images, max_prompt_chars, image_prices, thinking_prices, created_at > now() - interval '14 days' as is_new, twin_of from model_configs where enabled and kind = 'image' and $1 = any(features) order by label, id`,
      [feature],
    ),
    modelStats(feature),
    falCreditUsd(pool, fal),
    runTimes(feature),
  ]);
  // One model of each duplicate pair (lib/model-twins.ts). No fal row has a twin among the image models, so fal's credit lock never swaps one.
  const models = (await onePerPair(pool, rows)).map((r) => {
    const shown = (p: Record<string, string>) =>
      Object.entries(p)
        .filter(([k]) => (feature !== 'seamless_pattern' && feature !== 'angle_grid') || SEAMLESS_RESOLUTIONS.includes(k))
        .map(([k, v]) => [k, r.provider === 'mock' ? '0.0000' : (Number(v) * callsPerJob(feature)).toFixed(4)] as const);
    const prices = shown(imagePricesFor(r));
    const st = stats.get(r.id) ?? { passes: 0, total: 0, ok: 0, bad: 0 };
    return {
      id: r.id as string,
      label: r.label as string,
      provider: r.provider as string,
      isMock: r.provider === 'mock',
      ratios: r.ratios as string[],
      resolutions: prices.map(([k]) => k),
      prices: Object.fromEntries(prices),
      extraImageUsd: r.provider === 'mock' ? 0 : (EXTRA_INPUT_IMAGE_USD[r.endpoint] ?? 0) * callsPerJob(feature),
      maxImages: r.max_images as number,
      maxPromptChars: promptLimit(r.max_prompt_chars),
      textToImage: textToImage(r),
      thinking: r.thinking_levels as string[],
      thinkingPrices: Object.fromEntries((r.thinking_levels as string[]).map((t) => [t, Object.fromEntries(shown(imagePricesFor(r, t)))])),
      qualityPrices: Object.fromEntries(Object.entries(QUALITY_PRICES[r.endpoint] ?? {}).map(([q, p]) => [q, Object.fromEntries(shown(p))])),
      isNew: r.is_new as boolean,
      creditUsd: r.provider === 'fal' && company ? falCredit : null,
      creditShown: g.session.user.role === 'admin' && company, // members see that a model is out of budget, not the provider's balance
      ...scoreOf(st),
      passes: st.passes,
      total: st.total,
      typicalSec: times.get(r.id) ?? null,
    };
  });
  const ranking = models.map((m) => ({ id: m.id, score: m.score, usd: Math.min(...Object.values(m.prices).map(Number)), vertex: m.provider === 'vertex' }));
  // Create Image only (`?feature=image`): while the active Vertex account runs on credits alone, its models are ranked among themselves and the best is the pre-selection.
  const onVertex = ranking.filter((m) => m.vertex);
  const onCredits = feature === 'image' && onVertex.length > 0 && (await vertexOnCredits(pool));
  const ranked = rank(onCredits ? onVertex : ranking);
  const recommended = onCredits ? ranked.best : ranked.recommended;
  return Response.json({ models: models.map((m) => ({ ...m, recommended: m.id === recommended })) });
}
