import { withTransaction } from '@cvs/core/ledger';
import { STORYBOARD_MAX_REDOS, type StoryboardScene, storyboardImagePrompt } from '@cvs/core/storyboard';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { MAX_BATCH } from '@/lib/apps';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { copyResult, runJob } from '@/lib/in-process';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { boardView, clearSubmitting, IMAGES_FULL, imagesSent, isFailed, notFound, ownBoard, patchScene, refuse, sceneImageModel, STALE, submittingNow } from '@/lib/storyboard';

/**
 * Makes scene stills of a draft at `rev`: `{ rev, scene? }`. Without `scene`, the first image of every scene that has none (free of the redo count); with it (a key), that
 * scene's image again, which is one of its STORYBOARD_MAX_REDOS redos once it has had one (a redo, a re-image after a rewrite, a retry of a failed one) and is refused while
 * its image is still being made. Each image is a normal job (POST /api/jobs: its caps, estimate and ledger) of the board's image batch, which takes at most MAX_BATCH.
 * The scenes are claimed under the board's lock (rev + 1 and a `submitting` mark on each), so two requests at once make the images once; the jobs are made after the
 * lock is let go, and each id (with its redo) is stored on its scene as soon as its job exists. A job the jobs route refuses stops the rest and its answer is returned
 * (the batch limit in Vietnamese); the images made before it are kept.
 * Same person and setting across scenes: without `scene`, scene 1 goes first and alone while it has no image, the rest marked `waiting` (the page asks for them once
 * it succeeded, after a reload too). Any image of scenes 2..N is refused while scene 1's still is being made, and while it failed or is gone with a redo left. Any image of scenes 2..N is sent with scene 1's still, when it has succeeded and the image model takes 2 inputs, copied into an
 * input (copyResult, as a render copies each still) as the second image after the product photo, with STORYBOARD_ANCHOR in its prompt.
 * An agent confirms the images' price in the claim, before the scenes are marked (below); the jobs then ask no confirm of their own, each held to its own price (runJob `chargedUsd`).
 */
const FIRST_BROKEN = 'Ảnh cảnh 1 bị lỗi hoặc đã bị xoá. Hãy tạo lại ảnh cảnh 1 trước, các cảnh còn lại sẽ theo ảnh đó.';

export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; scene?: unknown } | null;
  if (!Number.isInteger(body?.rev) || (body!.scene !== undefined && typeof body!.scene !== 'string')) return refuse('Gửi rev và, nếu chỉ tạo lại một cảnh, khoá của cảnh đó.', 400);
  const agent = await agentPrecheck(g, request, body);
  if (agent instanceof Response) return agent;
  const userId = g.session.user.id;
  const fal = await falBalance();
  type Model = NonNullable<Awaited<ReturnType<typeof sceneImageModel>>>;
  // One image's price: with scene 1's still as its second input where it anchors, 0 on a mock model (as api/jobs books it).
  const imageUsd = (m: Model, anchored: boolean) => (m.isMock ? '0' : anchored ? m.anchoredUsd : m.estimateUsd);
  const claim = await withTransaction(pool, async (tx): Promise<Response | { targets: StoryboardScene[]; model: Model; aspect: string; product: string; batch: string; storeId: string | null; first: string; anchor: string | null }> => {
    const b = await ownBoard(tx, id, userId, g.workspaceId, true);
    if (!b) return notFound();
    if (b.status !== 'draft' || b.rev !== body!.rev) return refuse(b.status === 'writing' ? 'AI đang viết kịch bản. Hãy đợi xong rồi tạo ảnh.' : STALE);
    if (!b.product_asset_id) return refuse('Ảnh sản phẩm của kịch bản đã bị xoá. Hãy tạo kịch bản mới.');
    const first = b.scenes[0]!;
    const firstJob = first.imageJobId
      ? ((await tx.query('select status, output_asset_id, (deleted_at is not null or purged_at is not null) as gone from jobs where id = $1', [first.imageJobId])).rows[0] as
          | { status: string; output_asset_id: string | null; gone: boolean }
          | undefined)
      : undefined;
    // An image of scenes 2..N waits while scene 1's still is being made, and asks for scene 1 to be redone when its still failed or is gone, so it is never made
    // without the anchor by surprise; once scene 1 has no redo left, the rest go without it.
    const firstMaking = submittingNow(first) || (!!firstJob && firstJob.status !== 'succeeded' && !isFailed(firstJob.status));
    const firstBroken = !!firstJob && (isFailed(firstJob.status) || (firstJob.status === 'succeeded' && (firstJob.gone || !firstJob.output_asset_id))) && first.redos < STORYBOARD_MAX_REDOS;
    let targets: StoryboardScene[];
    let waiting: StoryboardScene[] = [];
    if (body!.scene !== undefined) {
      const i = b.scenes.findIndex((s) => s.key === body!.scene);
      if (i < 0) return refuse('Không có cảnh này.', 404);
      const s = b.scenes[i]!;
      if (submittingNow(s)) return refuse(`Ảnh cảnh ${i + 1} đang được tạo.`);
      if (i > 0 && firstMaking) return refuse('Ảnh cảnh 1 đang được tạo. Hãy đợi xong rồi tạo lại ảnh cảnh này, để giữ cùng người và bối cảnh.');
      if (i > 0 && firstBroken) return refuse(FIRST_BROKEN);
      if (s.imageJobId) {
        const status = (await tx.query('select status from jobs where id = $1', [s.imageJobId])).rows[0]?.status as string | undefined;
        if (status && status !== 'succeeded' && !isFailed(status)) return refuse(`Ảnh cảnh ${i + 1} đang được tạo.`);
        if (s.redos >= STORYBOARD_MAX_REDOS) return refuse(`Cảnh ${i + 1} đã hết ${STORYBOARD_MAX_REDOS} lần tạo lại ảnh.`);
      }
      targets = [s];
    } else {
      targets = b.scenes.filter((s) => !s.imageJobId && !submittingNow(s));
      if (targets.length === 0) return refuse('Mọi cảnh đã có ảnh.');
      if (targets[0] === first) {
        waiting = targets.slice(1);
        targets = [first];
      } else if (firstMaking) return refuse('Ảnh cảnh 1 đang được tạo. Các cảnh còn lại sẽ được tạo khi ảnh này xong.');
      else if (firstBroken) return refuse(FIRST_BROKEN);
    }
    if ((await imagesSent(tx, b)) + targets.length > MAX_BATCH) return refuse(IMAGES_FULL);
    const model = await sceneImageModel(tx, b.aspect, fal);
    if (!model) return refuse('Chưa có mô hình ảnh nào làm được tỉ lệ này.');
    // A stale scene 1 still (its prompt rewritten since) still anchors: it shows the person and setting the seller kept, and a redo of scene 1 replaces it.
    const anchor = model.maxImages >= 2 && firstJob?.status === 'succeeded' && !firstJob.gone ? firstJob.output_asset_id : null;
    if (agent) {
      // An agent confirms the images' price (the sum of imageUsd, each job's ceiling below) before the scenes are claimed, so a dry run or a stale price leaves the
      // board as it was (same rev, no mark). A confirmed send whose jobs are then refused has still spent its confirm: a resend replays 201 with `{ id }`, the board's id.
      const usd = targets.reduce((sum, s) => sum + Number(imageUsd(model, !!anchor && s.key !== first.key)), 0);
      const charged = await agentCharge(tx, agent, usd, { status: 201, body: { id } });
      if (charged) return charged;
    }
    await tx.query('update storyboards set rev = rev + 1 where id = $1', [id]);
    const at = new Date().toISOString();
    for (const s of waiting) await patchScene(tx, id, s.key, { waiting: true });
    // A claimed scene waits no more, so a job the jobs route refuses is not asked for again by itself.
    for (const s of targets) await patchScene(tx, id, s.key, { submitting: at }, ['waiting']);
    return { targets, model, aspect: b.aspect, product: b.product_asset_id, batch: b.image_batch, storeId: b.store_id, first: first.key, anchor };
  });
  // A refusal under the lock may be a concurrent send of the same confirm that won it: that send's answer, replayed (agentReplayed).
  if (claim instanceof Response) return (await agentReplayed(pool, agent)) ?? claim;

  let made = 0;
  let refused: Response | undefined;
  let anchorInput: string | undefined;
  try {
    for (const s of claim.targets) {
      const anchored = !!claim.anchor && s.key !== claim.first;
      if (anchored && !anchorInput) {
        const copy = await copyResult(userId, g.workspaceId, claim.anchor!);
        if (copy.error) {
          refused = refuse(copy.error.status === 429 ? 'Bạn đã tạo quá nhiều tệp trong một giờ. Hãy thử lại sau.' : 'Không lấy được ảnh cảnh 1 làm mẫu. Hãy tạo lại ảnh cảnh 1 rồi thử lại.', copy.error.status);
          break;
        }
        anchorInput = copy.asset.id;
      }
      const res = await runJob(request, {
        feature: 'image', modelId: claim.model.id, prompt: storyboardImagePrompt(s, anchored), ratio: claim.aspect, assetIds: anchored ? [claim.product, anchorInput] : [claim.product],
        storeId: claim.storeId, enhance: false, params: { resolution: claim.model.resolution, batch: claim.batch },
      }, { chargedUsd: agent ? imageUsd(claim.model, anchored) : undefined });
      if (res.status !== 201) {
        const error = ((await res.clone().json().catch(() => ({}))) as { error?: string }).error ?? '';
        refused = error.startsWith('a Run (params.batch) takes at most') ? refuse(IMAGES_FULL) : res;
        break;
      }
      await patchScene(pool, id, s.key, { imageJobId: ((await res.json()) as { id: string }).id, redos: s.redos + (s.imageJobId ? 1 : 0), ...(s.imageJobId && { pastJobIds: [...(s.pastJobIds ?? []), s.imageJobId] }) }, ['stale', 'submitting']);
      made++;
    }
  } finally {
    await clearSubmitting(pool, id, claim.targets.map((s) => s.key));
  }
  if (refused) return refused;
  return Response.json(await boardView(pool, (await ownBoard(pool, id, userId, g.workspaceId))!, fal), { status: 201 });
}
