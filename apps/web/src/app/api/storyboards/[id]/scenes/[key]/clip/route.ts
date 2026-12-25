import { withTransaction } from '@cvs/core/ledger';
import { usdPerSecondFor, videoRunUsd } from '@cvs/core/models';
import { effectiveClips, type StoryboardScene } from '@cvs/core/storyboard';
import { imageSizes } from '@cvs/db/assets';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { copyResult, runJob } from '@/lib/in-process';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { boardView, clearSubmitting, clipAudio, clipModels, endsOnNextStill, isFailed, MODEL_OFF, notFound, ownBoard, patchScene, refuse, STALE, submittingNow } from '@/lib/storyboard';

/**
 * The scene retry button: a new clip for scene `key` of a rendered board at `rev` (`{ rev }`), only when that scene's effective clip (the newest of its retry chain) failed, was
 * deleted or purged, or was never made (the jobs route refused it at the render); 409 while it is still being made, while a render or another retry is still submitting it,
 * or once it succeeded. The scene is claimed under the board's lock (rev + 1 and its `submitting` mark), so two retries at once make one job; the job is made after the
 * lock is let go and its id stored on the scene at once. It is the failed clip's one retry (POST /api/jobs `retryOf`, same inputs and model) while it can have one; a fresh
 * clip on a new copy of the scene's still only when it cannot (none, deleted or purged, already retried, or itself a retry), ending on a copy of the next scene's still as
 * the render does (endsOnNextStill). Any refusal of the jobs route is returned as
 * it is. A board whose join failed goes back to `rendering`, so the new clip's settle joins it. An agent confirms the clip's price in the claim, before the scene is
 * marked (below); the job then asks no confirm of its own (runJob `chargedUsd`, its ceiling).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const { id, key } = await params;
  const body = (await readJson(request)) as { rev?: unknown } | null;
  if (!Number.isInteger(body?.rev)) return refuse('Gửi rev của kịch bản.', 400);
  const agent = await agentPrecheck(g, request, body);
  if (agent instanceof Response) return agent;
  const userId = g.session.user.id;
  const fal = await falBalance();
  type Plan = { retryOf: string } | { image: string; end: string | undefined; model: Awaited<ReturnType<typeof clipModels>>['models'][number] };
  const claim = await withTransaction(pool, async (tx): Promise<Response | { plan: Plan; aspect: string; batch: string; motion: string; storeId: string | null; pastJobIds: string[]; chargedUsd: string | undefined }> => {
    const b = await ownBoard(tx, id, userId, g.workspaceId, true);
    if (!b) return notFound();
    const i = b.scenes.findIndex((s) => s.key === key);
    if (i < 0) return refuse('Không có cảnh này.', 404);
    if (!(b.status === 'rendering' || (b.status === 'failed' && b.rendered_at))) return refuse('Kịch bản này chưa làm video hoặc đang ghép.');
    if (b.rev !== body!.rev) return refuse(STALE);
    // A seamless video is one job for every scene: it has no clip of a scene to make again.
    if (b.seamless_job_id) return refuse('Video liền mạch không làm lại từng cảnh được.');
    const scene = b.scenes[i]!;
    if (submittingNow(scene)) return refuse(`Clip cảnh ${i + 1} đang được gửi đi. Hãy đợi một chút.`);
    const clip = (await effectiveClips(tx, id)).clips[i];
    if (clip && !clip.gone && !isFailed(clip.status)) return refuse(`Clip cảnh ${i + 1} ${clip.status === 'succeeded' ? 'đã xong' : 'đang được làm'}, không cần thử lại.`);
    // A failed clip can have one retry unless it is a retry itself or was retried already (api/jobs).
    const retryable =
      clip && !clip.gone && (await tx.query(`select 1 from jobs j where j.id = $1 and j.retry_of is null and not exists (select 1 from jobs r where r.retry_of = j.id)`, [clip.jobId])).rowCount;
    let plan: Plan;
    if (retryable) plan = { retryOf: clip!.jobId };
    else {
      const still = async (s: StoryboardScene | undefined) =>
        (await tx.query(`select output_asset_id from jobs where id = $1 and status = 'succeeded' and deleted_at is null and purged_at is null`, [s?.imageJobId ?? null])).rows[0]?.output_asset_id as string | undefined;
      const image = await still(scene);
      if (!image) return refuse(`Ảnh cảnh ${i + 1} đã bị xoá nên không làm lại clip được.`);
      const twins = (await tx.query('select id from model_configs where id = $1 or twin_of = $1 or id = (select twin_of from model_configs where id = $1)', [b.model_id])).rows.map((r) => r.id as string);
      const { models } = await clipModels(tx, b.aspect, fal);
      const model = models.find((m) => m.id === b.model_id) ?? models.find((m) => twins.includes(m.id));
      if (!model) return refuse(MODEL_OFF);
      // As at the render: the clip ends on the next scene's still where the model takes an end frame; with that still gone it ends where it likes (a crossfade).
      plan = { image, end: endsOnNextStill(model) ? await still(b.scenes[i + 1]) : undefined, model };
    }
    // The clip's price an agent confirms, and the job's ceiling (runJob `chargedUsd`).
    let chargedUsd: string | undefined;
    if (agent) {
      // An agent confirms the clip's price before the scene is claimed, so a dry run or a stale price leaves the board as it was (same rev, no mark). A retry is priced as
      // api/jobs prices it: the failed job's model at its price now, for its length and sound (0 for a mock job). A confirmed send whose job is then refused has still spent
      // its confirm: a resend replays 201 with `{ id }`, the board's id.
      if ('retryOf' in plan) {
        const r = (await tx.query(`select j.provider, j.duration_s, j.input_asset_ids, j.params->>'audio' as audio, j.params->>'endAssetId' as end_id, m.enabled, m.endpoint, m.usd_per_second::text as usd from jobs j join model_configs m on m.id = j.model where j.id = $1`, [plan.retryOf])).rows[0];
        const mock = r?.provider === 'mock';
        const perSecond = r && r.usd !== null ? usdPerSecondFor({ endpoint: r.endpoint, usdPerSecond: r.usd }, r.audio ?? undefined) : undefined;
        // A model turned off since, or with no price for this clip, has nothing to confirm: refused before the confirm, as no retry could run on it.
        if (!r?.enabled || (!mock && perSecond === undefined)) return refuse(MODEL_OFF);
        chargedUsd = mock ? '0' : videoRunUsd(r.endpoint, perSecond!, r.duration_s, [...(await imageSizes(tx, r.input_asset_ids, g.workspaceId)), ...(r.end_id ? [null] : [])], 0);
      } else chargedUsd = plan.model.isMock ? '0' : plan.model.estimateUsd;
      const charged = await agentCharge(tx, agent, chargedUsd, { status: 201, body: { id } });
      if (charged) return charged;
    }
    await tx.query('update storyboards set rev = rev + 1 where id = $1', [id]);
    await patchScene(tx, id, key, { submitting: new Date().toISOString() });
    // The clip it replaces stays on the scene's cost.
    return { plan, aspect: b.aspect, batch: b.id, motion: scene.motion, storeId: b.store_id, pastJobIds: [...(scene.pastJobIds ?? []), ...(scene.clipJobId ? [scene.clipJobId] : [])], chargedUsd };
  });
  // A refusal under the lock may be a concurrent send of the same confirm that won it: that send's answer, replayed (agentReplayed).
  if (claim instanceof Response) return (await agentReplayed(pool, agent)) ?? claim;

  const { plan } = claim;
  let res: Response;
  try {
    if ('retryOf' in plan) res = await runJob(request, { retryOf: plan.retryOf }, { chargedUsd: claim.chargedUsd });
    else {
      const copy = await copyResult(userId, g.workspaceId, plan.image);
      // As at the render, a next still that cannot be copied (the hourly copy limit) only loses the end frame: the clip is made and the join is a crossfade.
      const endId = copy.asset && plan.end ? (await copyResult(userId, g.workspaceId, plan.end)).asset?.id : undefined;
      res = copy.error
        ? copy.error
        : await runJob(request, {
            feature: 'video', modelId: plan.model.id, prompt: claim.motion, ratio: claim.aspect, durationSec: plan.model.durationSec, assetIds: [copy.asset.id], storeId: claim.storeId,
            params: { batch: claim.batch, ...(endId && { endAssetId: endId }), ...(clipAudio(plan.model.endpoint) && { audio: clipAudio(plan.model.endpoint) }) },
          }, { chargedUsd: claim.chargedUsd });
    }
    if (res.status === 201) {
      const clipJobId = ((await res.clone().json()) as { id: string }).id;
      await patchScene(pool, id, key, { clipJobId, pastJobIds: claim.pastJobIds }, ['submitting']);
      await pool.query(`update storyboards set status = 'rendering', error = null, finished_at = null, status_at = now() where id = $1 and status in ('rendering', 'failed')`, [id]);
    }
  } finally {
    await clearSubmitting(pool, id, [key]);
  }
  if (res.status !== 201) return res;
  return Response.json(await boardView(pool, (await ownBoard(pool, id, userId, g.workspaceId))!, fal), { status: 201 });
}
