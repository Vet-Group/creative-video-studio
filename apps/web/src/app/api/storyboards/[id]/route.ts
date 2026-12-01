import { randomUUID } from 'node:crypto';
import { withTransaction } from '@cvs/core/ledger';
import { STORYBOARD_MAX_SCENES, STORYBOARD_MIN_SCENES, STORYBOARD_PROMPT_MAX, STORYBOARD_VI_MAX, type StoryboardScene } from '@cvs/core/storyboard';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { boardView, clipModels, MODEL_OFF, notFound, ownBoard, refuse, STALE, submittingNow } from '@/lib/storyboard';

/** One of the caller's boards as the page reads it (lib/storyboard.ts boardView), polled while it writes, makes images or renders. */
export async function GET(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const b = await ownBoard(pool, (await params).id, g.session.user.id, g.workspaceId);
  if (!b) return notFound();
  return Response.json(await boardView(pool, b, await falBalance()));
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max ? v.trim() : null);

/**
 * The seller's edits to a draft: `{ rev, scenes?, modelId? }`. `scenes` is the whole list, STORYBOARD_MIN_SCENES to STORYBOARD_MAX_SCENES of `{ key?, vi, image, motion }`:
 * a known key keeps its image, redo count and jobs (an image whose prompt changed is marked stale), a missing or unknown one is a new scene (with the board's cast line). `modelId` is one of the
 * board's clip models, whose clip length comes with it. 409 unless the board is a draft at `rev`, and while a scene whose still is still being made (images route) would
 * lose it or change its prompt, so the new still is never stored as up to date for a prompt it was not made from; the answer is the board with its new rev.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; scenes?: unknown; modelId?: unknown } | null;
  if (!Number.isInteger(body?.rev) || (body!.scenes === undefined && body!.modelId === undefined)) return refuse('Gửi rev cùng các cảnh hoặc mô hình.', 400);
  let scenes: { key?: string; vi: string; image: string; motion: string }[] | undefined;
  if (body!.scenes !== undefined) {
    const list = body!.scenes;
    if (!Array.isArray(list) || list.length < STORYBOARD_MIN_SCENES || list.length > STORYBOARD_MAX_SCENES) return refuse(`Kịch bản cần từ ${STORYBOARD_MIN_SCENES} đến ${STORYBOARD_MAX_SCENES} cảnh.`, 400);
    scenes = [];
    for (const [i, s] of list.entries()) {
      const vi = text(s?.vi, STORYBOARD_VI_MAX);
      const image = text(s?.image, STORYBOARD_PROMPT_MAX);
      const motion = text(s?.motion, STORYBOARD_PROMPT_MAX);
      if (!vi || !image || !motion || (s.key !== undefined && typeof s.key !== 'string')) return refuse(`Cảnh ${i + 1}: mô tả (tối đa ${STORYBOARD_VI_MAX} ký tự) và hai prompt (tối đa ${STORYBOARD_PROMPT_MAX} ký tự) không được để trống.`, 400);
      scenes.push({ key: s.key, vi, image, motion });
    }
    if (new Set(scenes.flatMap((s) => (s.key ? [s.key] : []))).size !== scenes.filter((s) => s.key).length) return refuse('Hai cảnh không được trùng nhau.', 400);
  }
  if (body!.modelId !== undefined && typeof body!.modelId !== 'string') return refuse('Mô hình không đúng.', 400);
  const fal = await falBalance();
  const answer = await withTransaction(pool, async (tx): Promise<Response> => {
    const b = await ownBoard(tx, id, g.session.user.id, g.workspaceId, true);
    if (!b) return notFound();
    if (b.status !== 'draft' || b.rev !== body!.rev) return refuse(b.status === 'writing' ? 'AI đang viết kịch bản. Hãy đợi xong rồi sửa.' : STALE);
    const held = scenes ? b.scenes.findIndex((o) => submittingNow(o) && scenes.find((s) => s.key === o.key)?.image !== o.image) : -1;
    if (held >= 0) return refuse(`Ảnh cảnh ${held + 1} đang được tạo. Hãy đợi xong rồi sửa.`);
    const next: StoryboardScene[] = scenes
      ? scenes.map((s) => {
          const old = b.scenes.find((o) => o.key === s.key);
          if (!old) return { key: randomUUID().slice(0, 8), vi: s.vi, image: s.image, motion: s.motion, cast: b.scenes[0]?.cast, redos: 0 };
          return { ...old, vi: s.vi, image: s.image, motion: s.motion, ...(old.imageJobId && (old.stale || old.image !== s.image) ? { stale: true } : {}) };
        })
      : b.scenes;
    let model = { id: b.model_id, durationSec: b.duration_s };
    if (typeof body!.modelId === 'string' && body!.modelId !== b.model_id) {
      const m = (await clipModels(tx, b.aspect, fal)).models.find((x) => x.id === body!.modelId);
      if (!m) return refuse(MODEL_OFF);
      model = m;
    }
    const saved = (await tx.query(`update storyboards set scenes = $2, model_id = $3, duration_s = $4, rev = rev + 1 where id = $1 returning rev`, [id, JSON.stringify(next), model.id, model.durationSec])).rows[0];
    return Response.json(await boardView(tx, { ...b, scenes: next, model_id: model.id, duration_s: model.durationSec, rev: saved.rev }, fal));
  });
  return answer;
}

/** Deletes one of the caller's boards (soft: its scene images and clips are normal jobs that stay in History, and the joined video stays stored). */
export async function DELETE(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const { rowCount } = await pool.query(`update storyboards set deleted_at = now() where id = $1 and user_id = $2 and workspace_id = $3 and deleted_at is null`, [id, g.session.user.id, g.workspaceId]);
  if (!rowCount) return notFound();
  return Response.json({ id, deleted: true });
}
