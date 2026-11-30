import { withTransaction } from '@cvs/core/ledger';
import { checkCaps, dailyClips } from '@cvs/core/limits';
import { STORYBOARD_MAX_SCENES, STORYBOARD_MIN_SCENES } from '@cvs/core/storyboard';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { CAP_MESSAGES } from '@/lib/caps';
import { copyResult, runJob } from '@/lib/in-process';
import { guard } from '@/lib/session';
import { BOARD_COLUMNS, type BoardRow, boardView, clipAudio, clipModels, clipsShort, MODEL_OFF, notFound, refuse, STALE } from '@/lib/storyboard';

/**
 * The make-video button: one clip per scene of a draft at `rev`, from that scene's still, then the worker joins them. `{ rev, maxUsd }`, `maxUsd` the total the seller was shown.
 * The board is claimed first (draft at `rev` -> `rendering`), so a second render of it is 409 and makes nothing; a check that fails after the claim puts it back to
 * draft. Checks, in order: 3 to 5 scenes; every scene's still made and not deleted or purged; the board's model or its enabled twin (lib/storyboard.ts clipModels);
 * the total not above `maxUsd` (409 with `estimateUsd`); then, under the caps lock, the daily clip cap for every clip at once and the monthly caps (429 with
 * `clipsToday`). Each clip is then a normal job (POST /api/jobs) of the board's clip batch (`params.batch` = the board id) on a copy of its still; a clip the jobs route
 * refuses leaves its scene without one (the scene retry button), and a render that made no clip at all goes back to draft with that refusal.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; maxUsd?: unknown } | null;
  if (!Number.isInteger(body?.rev) || typeof body!.maxUsd !== 'number' || !Number.isFinite(body!.maxUsd) || body!.maxUsd < 0) return refuse('Gửi rev và maxUsd (tổng giá bạn đã thấy).', 400);
  const userId = g.session.user.id;
  const b = (
    await pool.query(
      `update storyboards set status = 'rendering', rev = rev + 1, status_at = now(), rendered_at = now(), error = null
        where id = $1 and user_id = $2 and workspace_id = $3 and deleted_at is null and status = 'draft' and rev = $4 returning ${BOARD_COLUMNS}`,
      [id, userId, g.workspaceId, body!.rev],
    )
  ).rows[0] as BoardRow | undefined;
  if (!b) return (await pool.query('select 1 from storyboards where id = $1 and user_id = $2 and workspace_id = $3 and deleted_at is null', [id, userId, g.workspaceId])).rowCount ? refuse(STALE) : notFound();
  const back = async (res: Response) => {
    await pool.query(`update storyboards set status = 'draft', rendered_at = null, status_at = now() where id = $1 and status = 'rendering' and rev = $2`, [id, b.rev]);
    return res;
  };

  const n = b.scenes.length;
  if (n < STORYBOARD_MIN_SCENES || n > STORYBOARD_MAX_SCENES) return back(refuse(`Kịch bản cần từ ${STORYBOARD_MIN_SCENES} đến ${STORYBOARD_MAX_SCENES} cảnh.`, 400));
  const images = new Map(
    (
      await pool.query(`select id, status, output_asset_id, (deleted_at is not null or purged_at is not null) as gone from jobs where id = any($1::text[])`, [b.scenes.map((s) => s.imageJobId).filter(Boolean)])
    ).rows.map((r) => [r.id as string, r as { status: string; output_asset_id: string | null; gone: boolean }]),
  );
  for (const [i, s] of b.scenes.entries()) {
    const image = s.imageJobId ? images.get(s.imageJobId) : undefined;
    if (!image || image.status !== 'succeeded') return back(refuse(`Cảnh ${i + 1} chưa có ảnh. Hãy tạo ảnh cho mọi cảnh trước.`));
    if (image.gone || !image.output_asset_id) return back(refuse(`Ảnh cảnh ${i + 1} đã bị xoá, hãy tạo lại ảnh`));
  }
  // The board's model, or the twin offered in its place (a disabled row moves to its enabled twin, as a custom app's Run does).
  const twins = (await pool.query('select id from model_configs where id = $1 or twin_of = $1 or id = (select twin_of from model_configs where id = $1)', [b.model_id])).rows.map((r) => r.id as string);
  const { models } = await clipModels(pool, b.aspect);
  const model = models.find((m) => m.id === b.model_id) ?? models.find((m) => twins.includes(m.id));
  if (!model) return back(refuse(MODEL_OFF));
  const total = (Number(model.estimateUsd) * n).toFixed(4);
  if (Number(total) > body!.maxUsd + 1e-9) return back(refuse(`Giá đã thay đổi: video này bây giờ khoảng $${Number(total).toFixed(2)}. Hãy kiểm tra lại giá.`, 409, { estimateUsd: total }));
  const capped = await withTransaction(pool, async (tx): Promise<Response | null> => {
    // Under the lock a Run takes, so the slots counted here are not taken by another Run meanwhile; each clip's own Run takes it again (a parallel Run may still take a slot between).
    await tx.query(`select pg_advisory_xact_lock(hashtext('caps'))`);
    const clips = await dailyClips(tx, userId);
    const clipsToday = { used: clips.today, cap: clips.cap };
    if (clips.today + n > clips.cap) return refuse(clipsShort(n, clips.today, clips.cap), 429, { clipsToday });
    const cap = await checkCaps(tx, userId, model.provider === 'mock' ? '0' : total, undefined, 'video');
    return cap ? refuse(CAP_MESSAGES[cap], 429, { clipsToday }) : null;
  });
  if (capped) return back(capped);

  const scenes = [...b.scenes];
  let firstRefusal: Response | undefined;
  for (const [i, s] of scenes.entries()) {
    const copy = await copyResult(userId, g.workspaceId, images.get(s.imageJobId!)!.output_asset_id!);
    const res = copy.error
      ? copy.error
      : await runJob(request, {
          feature: 'video', modelId: model.id, prompt: s.motion, ratio: b.aspect, durationSec: model.durationSec, assetIds: [copy.asset.id], storeId: b.store_id,
          params: { batch: b.id, ...(clipAudio(model.endpoint) && { audio: clipAudio(model.endpoint) }) },
        });
    if (res.status === 201) scenes[i] = { ...s, clipJobId: ((await res.json()) as { id: string }).id };
    else firstRefusal ??= res;
  }
  if (!scenes.some((s) => s.clipJobId)) return back(firstRefusal!);
  const saved = (
    await pool.query(`update storyboards set scenes = $2, model_id = $3, duration_s = $4, rev = rev + 1 where id = $1 and status = 'rendering' returning ${BOARD_COLUMNS}`, [id, JSON.stringify(scenes), model.id, model.durationSec])
  ).rows[0] as BoardRow | undefined;
  return Response.json(await boardView(pool, saved ?? { ...b, scenes }), { status: 201 });
}
