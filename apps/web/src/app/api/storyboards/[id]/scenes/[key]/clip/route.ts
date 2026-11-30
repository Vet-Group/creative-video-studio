import { withTransaction } from '@cvs/core/ledger';
import { effectiveClips } from '@cvs/core/storyboard';
import { readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { copyResult, runJob } from '@/lib/in-process';
import { guard } from '@/lib/session';
import { boardView, clipAudio, clipModels, isFailed, MODEL_OFF, notFound, ownBoard, refuse, STALE } from '@/lib/storyboard';

/**
 * The scene retry button: a new clip for scene `key` of a rendered board at `rev` (`{ rev }`), only when that scene's effective clip (the newest of its retry chain) failed, was
 * deleted or purged, or was never made (the jobs route refused it at the render); 409 while it is still being made or once it succeeded. Decided on the server with the
 * board locked, so two retries at once make one job. It is the failed clip's one retry (POST /api/jobs `retryOf`, same inputs and model) when the jobs route takes that,
 * else a fresh clip on a new copy of the scene's still. A board whose join failed goes back to `rendering`, so the new clip's settle joins it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const { id, key } = await params;
  const body = (await readJson(request)) as { rev?: unknown } | null;
  if (!Number.isInteger(body?.rev)) return refuse('Gửi rev của kịch bản.', 400);
  const userId = g.session.user.id;
  return withTransaction(pool, async (tx): Promise<Response> => {
    const b = await ownBoard(tx, id, userId, g.workspaceId, true);
    if (!b) return notFound();
    const i = b.scenes.findIndex((s) => s.key === key);
    if (i < 0) return refuse('Không có cảnh này.', 404);
    if (!(b.status === 'rendering' || (b.status === 'failed' && b.rendered_at))) return refuse('Kịch bản này chưa làm video hoặc đang ghép.');
    if (b.rev !== body!.rev) return refuse(STALE);
    const clip = (await effectiveClips(tx, id)).clips[i];
    if (clip && !clip.gone && !isFailed(clip.status)) return refuse(`Clip cảnh ${i + 1} ${clip.status === 'succeeded' ? 'đã xong' : 'đang được làm'}, không cần thử lại.`);
    let res = clip && !clip.gone ? await runJob(request, { retryOf: clip.jobId }) : undefined;
    if (res?.status !== 201) {
      // No retry to make (none, deleted, already a retry, or refused): a fresh clip of the scene's still on the board's model or its twin offered now.
      const scene = b.scenes[i]!;
      const image = (await tx.query(`select output_asset_id from jobs where id = $1 and status = 'succeeded' and deleted_at is null and purged_at is null`, [scene.imageJobId ?? null])).rows[0]?.output_asset_id as string | undefined;
      if (!image) return refuse(`Ảnh cảnh ${i + 1} đã bị xoá nên không làm lại clip được.`);
      const twins = (await tx.query('select id from model_configs where id = $1 or twin_of = $1 or id = (select twin_of from model_configs where id = $1)', [b.model_id])).rows.map((r) => r.id as string);
      const { models } = await clipModels(tx, b.aspect);
      const model = models.find((m) => m.id === b.model_id) ?? models.find((m) => twins.includes(m.id));
      if (!model) return refuse(MODEL_OFF);
      const copy = await copyResult(userId, g.workspaceId, image);
      if (copy.error) return copy.error;
      res = await runJob(request, {
        feature: 'video', modelId: model.id, prompt: scene.motion, ratio: b.aspect, durationSec: model.durationSec, assetIds: [copy.asset.id], storeId: b.store_id,
        params: { batch: b.id, ...(clipAudio(model.endpoint) && { audio: clipAudio(model.endpoint) }) },
      });
      if (res.status !== 201) return res;
    }
    const clipJobId = ((await res.json()) as { id: string }).id;
    const scenes = b.scenes.map((s, j) => (j === i ? { ...s, clipJobId } : s));
    const rev = (await tx.query(`update storyboards set scenes = $2, status = 'rendering', error = null, finished_at = null, status_at = now(), rev = rev + 1 where id = $1 returning rev`, [id, JSON.stringify(scenes)])).rows[0].rev as number;
    return Response.json(await boardView(tx, { ...b, scenes, status: 'rendering', error: null, rev }), { status: 201 });
  });
}
