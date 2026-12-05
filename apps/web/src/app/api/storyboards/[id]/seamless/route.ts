import { type Queryable, withTransaction } from '@cvs/core/ledger';
import { checkCaps, dailyClips } from '@cvs/core/limits';
import { seamlessPrompt, STORYBOARD_MAX_SCENES, STORYBOARD_MIN_SCENES, STORYBOARD_SEAMLESS_SCENE_SEC } from '@cvs/core/storyboard';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { CAP_MESSAGES } from '@/lib/caps';
import { copyResult, runJob } from '@/lib/in-process';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { BOARD_COLUMNS, type BoardRow, boardView, clearSubmitting, clipsShort, MODEL_OFF, notFound, ownBoard, refuse, STALE, SUBMIT_MS, sceneStills, seamlessModel, submittingNow } from '@/lib/storyboard';

/**
 * The seamless-video button: one Kling 4.0 job (lib/storyboard.ts seamlessModel) makes the whole video of a draft at `rev` from every scene's still, STORYBOARD_SEAMLESS_SCENE_SEC
 * a scene, each scene's motion one shot of it (fal.ts). `{ rev, maxUsd }` as for the make-video button. The board is claimed first (draft at `rev` -> `rendering`), so a second
 * request is 409 and makes nothing; a check that fails after the claim puts it back to draft. Checks, in order: 3 to 5 scenes; every scene's still made and not deleted or
 * purged; the model on and payable from the fal balance; the price not above `maxUsd` (409 with `estimateUsd`); then, under the caps lock, the daily clip cap for one clip per
 * scene (the job counts as that many, core limits.ts) and the monthly caps (429 with `clipsToday`). The job is a normal one (POST /api/jobs) of the board's clip batch on
 * copies of the stills, so its price is booked once on it and a failure refunded like any job's; its id is kept on the board, and the worker makes its clip the board's
 * video (apps/worker/src/storyboard.ts settleSeamless). A refusal of the jobs route puts the board back to draft and is returned as it is.
 * An agent confirms the price once, in the claim's transaction, as on the make-video button (render route); the job then asks no confirm of its own and is held
 * to that price (runJob `chargedUsd`).
 */
export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; maxUsd?: unknown } | null;
  if (!Number.isInteger(body?.rev) || typeof body!.maxUsd !== 'number' || !Number.isFinite(body!.maxUsd) || body!.maxUsd < 0) return refuse('Gửi rev và maxUsd (tổng giá bạn đã thấy).', 400);
  const maxUsd = body!.maxUsd; // narrowed here, read in the closures below
  const agent = await agentPrecheck(g, request, body);
  if (agent instanceof Response) return agent;
  const userId = g.session.user.id;
  const fal = await falBalance();

  // The checks after the claim, up to the price, on `q`; `usd` is what the caps and an agent's confirm count (a mock job books 0 USD, see the ledger). An agent's
  // agreed price is its confirm (agentCharge answers confirm_stale), not `maxUsd`.
  const priced = async (q: Queryable, b: BoardRow) => {
    const n = b.scenes.length;
    if (n < STORYBOARD_MIN_SCENES || n > STORYBOARD_MAX_SCENES) return refuse(`Kịch bản cần từ ${STORYBOARD_MIN_SCENES} đến ${STORYBOARD_MAX_SCENES} cảnh.`, 400);
    const { images, refusal } = await sceneStills(q, b.scenes);
    if (refusal) return refusal;
    const model = await seamlessModel(q, b.aspect, n, fal);
    if (!model) return refuse(MODEL_OFF);
    if (!agent && Number(model.estimateUsd) > maxUsd + 1e-9) {
      return refuse(`Giá đã thay đổi: video này bây giờ khoảng $${Number(model.estimateUsd).toFixed(2)}. Hãy kiểm tra lại giá.`, 409, { estimateUsd: model.estimateUsd });
    }
    return { n, images, model, usd: model.provider === 'mock' ? '0' : model.estimateUsd };
  };
  const overCaps = async (tx: Queryable, n: number, usd: string): Promise<Response | null> => {
    // Up front, for the refusal that names the scenes; the job's own Run checks the same N slots again under the lock with its insert (api/jobs), so a parallel Run cannot slip in between.
    await tx.query(`select pg_advisory_xact_lock(hashtext('caps'))`);
    const clips = await dailyClips(tx, userId);
    const clipsToday = { used: clips.today, cap: clips.cap };
    if (clips.today + n > clips.cap) return refuse(clipsShort(n, clips.today, clips.cap), 429, { clipsToday });
    const cap = await checkCaps(tx, userId, usd, undefined, 'video');
    return cap ? refuse(CAP_MESSAGES[cap], 429, { clipsToday }) : null;
  };
  // As on the make-video button, every scene is marked as being submitted until the job's id is stored, so a scene retry from another tab is refused meanwhile (clip
  // route) and the board never reads as partial; a scene whose still another request is still making (its fresh mark) holds the claim in the same statement.
  const claim = async (q: Queryable) =>
    (
      await q.query(
        `update storyboards set status = 'rendering', rev = rev + 1, status_at = now(), rendered_at = now(), error = null, seamless_job_id = null,
                scenes = (select coalesce(jsonb_agg(e || jsonb_build_object('submitting', $5::text) order by o), '[]'::jsonb) from jsonb_array_elements(scenes) with ordinality t(e, o))
          where id = $1 and user_id = $2 and workspace_id = $3 and deleted_at is null and status = 'draft' and rev = $4
            and not exists (select 1 from jsonb_array_elements(scenes) e where (e->>'submitting')::timestamptz > $6::timestamptz) returning ${BOARD_COLUMNS}`,
        [id, userId, g.workspaceId, body!.rev, new Date().toISOString(), new Date(Date.now() - SUBMIT_MS).toISOString()],
      )
    ).rows[0] as BoardRow | undefined;
  // Why the board could not be claimed: not found, a scene whose still another request is still making, else it changed elsewhere.
  const unclaimable = async (q: Queryable) => {
    const cur = await ownBoard(q, id, userId, g.workspaceId);
    if (!cur) return notFound();
    const i = cur.status === 'draft' && cur.rev === body!.rev ? cur.scenes.findIndex((s) => submittingNow(s)) : -1;
    return refuse(i >= 0 ? `Ảnh cảnh ${i + 1} đang được tạo. Hãy đợi xong rồi làm video.` : STALE);
  };
  // Puts a claimed board back to draft, for a check that fails after the claim.
  const back = async (b: BoardRow, res: Response) => {
    await pool.query(`update storyboards set status = 'draft', rendered_at = null, status_at = now() where id = $1 and status = 'rendering' and rev = $2`, [id, b.rev]);
    await clearSubmitting(pool, id);
    return res;
  };

  type Claimed = { b: BoardRow; p: Exclude<Awaited<ReturnType<typeof priced>>, Response> };
  let claimed: Response | Claimed;
  if (agent) {
    // One transaction for the caps, the claim, the price and the confirm, as on the make-video button (render route): any refusal rolls the claim back and leaves the
    // confirm unspent. Only a send whose job is then refused (409 confirm_stale when its price rose since) has spent it: a resend replays 201 with `{ id }`, the board's id.
    claimed = await withTransaction(pool, async (tx): Promise<Response | Claimed> => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('caps'))`);
      await tx.query('savepoint claim');
      const b = await claim(tx);
      if (!b) return unclaimable(tx);
      const p = await priced(tx, b);
      const refused = p instanceof Response ? p : ((await overCaps(tx, p.n, p.usd)) ?? (await agentCharge(tx, agent, p.usd, { status: 201, body: { id } })));
      if (refused) {
        await tx.query('rollback to savepoint claim');
        return refused;
      }
      return { b, p: p as Claimed['p'] };
    });
  } else {
    const b = await claim(pool);
    if (!b) claimed = await unclaimable(pool);
    else {
      const p = await priced(pool, b);
      const capped = p instanceof Response ? p : await withTransaction(pool, (tx) => overCaps(tx, p.n, p.usd));
      claimed = capped ? await back(b, capped) : { b, p: p as Claimed['p'] };
    }
  }
  // A refusal under the lock may be a concurrent send of the same confirm that won it: that send's answer, replayed (agentReplayed).
  if (claimed instanceof Response) return (await agentReplayed(pool, agent)) ?? claimed;
  const { b, p } = claimed;
  const { n, images, model } = p;

  let res: Response;
  try {
    const assetIds: string[] = [];
    for (const s of b.scenes) {
      const copy = await copyResult(userId, g.workspaceId, images.get(s.imageJobId!)!.output_asset_id!);
      if (copy.error) return back(b, copy.error);
      assetIds.push(copy.asset.id);
    }
    res = await runJob(request, {
      feature: 'video', modelId: model.id, prompt: seamlessPrompt(b.scenes.map((s) => s.motion)), ratio: b.aspect, durationSec: STORYBOARD_SEAMLESS_SCENE_SEC * n, assetIds, storeId: b.store_id,
      params: { batch: b.id },
    }, { chargedUsd: agent ? p.usd : undefined });
  } catch (e) {
    await back(b, new Response(null));
    throw e;
  }
  if (res.status !== 201) return back(b, res);
  const jobId = ((await res.json()) as { id: string }).id;
  await pool.query(`update storyboards set seamless_job_id = $2, rev = rev + 1 where id = $1 and status = 'rendering'`, [id, jobId]);
  await clearSubmitting(pool, id);
  const saved = (await pool.query(`select ${BOARD_COLUMNS} from storyboards where id = $1 and status = 'rendering'`, [id])).rows[0] as BoardRow | undefined;
  return Response.json(await boardView(pool, saved ?? (await ownBoard(pool, id, userId, g.workspaceId))!, fal), { status: 201 });
}
