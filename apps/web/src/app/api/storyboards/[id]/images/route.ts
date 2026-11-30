import { withTransaction } from '@cvs/core/ledger';
import { STORYBOARD_MAX_REDOS, type StoryboardScene, storyboardImagePrompt } from '@cvs/core/storyboard';
import { MAX_BATCH } from '@/lib/apps';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { runJob } from '@/lib/in-process';
import { guard } from '@/lib/session';
import { boardView, IMAGES_FULL, imagesSent, isFailed, notFound, ownBoard, refuse, sceneImageModel, STALE } from '@/lib/storyboard';

/**
 * Makes scene stills of a draft at `rev`: `{ rev, scene? }`. Without `scene`, the first image of every scene that has none (free of the redo count); with it (a key), that
 * scene's image again, which is one of its STORYBOARD_MAX_REDOS redos once it has had one (a redo, a re-image after a rewrite, a retry of a failed one) and is refused while
 * its image is still being made. Each image is a normal job (POST /api/jobs: its caps, estimate and ledger) of the board's image batch, which takes at most MAX_BATCH.
 * The board stays locked while the jobs are made, so two requests at once make the images once. A job the jobs route refuses stops the rest and its answer is returned
 * (the batch limit in Vietnamese); the images made before it are kept.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; scene?: unknown } | null;
  if (!Number.isInteger(body?.rev) || (body!.scene !== undefined && typeof body!.scene !== 'string')) return refuse('Gửi rev và, nếu chỉ tạo lại một cảnh, khoá của cảnh đó.', 400);
  return withTransaction(pool, async (tx): Promise<Response> => {
    const b = await ownBoard(tx, id, g.session.user.id, g.workspaceId, true);
    if (!b) return notFound();
    if (b.status !== 'draft' || b.rev !== body!.rev) return refuse(b.status === 'writing' ? 'AI đang viết kịch bản. Hãy đợi xong rồi tạo ảnh.' : STALE);
    if (!b.product_asset_id) return refuse('Ảnh sản phẩm của kịch bản đã bị xoá. Hãy tạo kịch bản mới.');
    let targets: StoryboardScene[];
    if (body!.scene !== undefined) {
      const i = b.scenes.findIndex((s) => s.key === body!.scene);
      if (i < 0) return refuse('Không có cảnh này.', 404);
      const s = b.scenes[i]!;
      if (s.imageJobId) {
        const status = (await tx.query('select status from jobs where id = $1', [s.imageJobId])).rows[0]?.status as string | undefined;
        if (status && status !== 'succeeded' && !isFailed(status)) return refuse(`Ảnh cảnh ${i + 1} đang được tạo.`);
        if (s.redos >= STORYBOARD_MAX_REDOS) return refuse(`Cảnh ${i + 1} đã hết ${STORYBOARD_MAX_REDOS} lần tạo lại ảnh.`);
      }
      targets = [s];
    } else {
      targets = b.scenes.filter((s) => !s.imageJobId);
      if (targets.length === 0) return refuse('Mọi cảnh đã có ảnh.');
    }
    if ((await imagesSent(tx, b)) + targets.length > MAX_BATCH) return refuse(IMAGES_FULL);
    const model = await sceneImageModel(tx, b.aspect);
    if (!model) return refuse('Chưa có mô hình ảnh nào làm được tỉ lệ này.');
    const made = new Map<string, string>();
    let refused: Response | undefined;
    for (const s of targets) {
      const res = await runJob(request, {
        feature: 'image', modelId: model.id, prompt: storyboardImagePrompt(s), ratio: b.aspect, assetIds: [b.product_asset_id], storeId: b.store_id, enhance: false,
        params: { resolution: model.resolution, batch: b.image_batch },
      });
      if (res.status !== 201) {
        const error = ((await res.clone().json().catch(() => ({}))) as { error?: string }).error ?? '';
        refused = error.startsWith('a Run (params.batch) takes at most') ? refuse(IMAGES_FULL) : res;
        break;
      }
      made.set(s.key, ((await res.json()) as { id: string }).id);
    }
    if (made.size === 0) return refused!;
    const scenes = b.scenes.map((s) => (made.has(s.key) ? { ...s, imageJobId: made.get(s.key), redos: s.redos + (s.imageJobId ? 1 : 0), stale: undefined } : s));
    const rev = (await tx.query('update storyboards set scenes = $2, rev = rev + 1 where id = $1 returning rev', [id, JSON.stringify(scenes)])).rows[0].rev as number;
    return refused ?? Response.json(await boardView(tx, { ...b, scenes, rev }), { status: 201 });
  });
}
