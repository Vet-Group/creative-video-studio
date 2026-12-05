import { type Queryable, withTransaction } from '@cvs/core/ledger';
import { checkCaps, dailyClips } from '@cvs/core/limits';
import { STORYBOARD_MAX_SCENES, STORYBOARD_MIN_SCENES } from '@cvs/core/storyboard';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { CAP_MESSAGES } from '@/lib/caps';
import { copyResult, runJob } from '@/lib/in-process';
import { guard } from '@/lib/session';
import { falBalance } from '@/lib/provider-credit';
import { BOARD_COLUMNS, type BoardRow, boardView, clearSubmitting, clipAudio, clipModels, clipsShort, endsOnNextStill, MODEL_OFF, notFound, ownBoard, patchScene, refuse, STALE, SUBMIT_MS, sceneStills, submittingNow } from '@/lib/storyboard';

/**
 * The make-video button: one clip per scene of a draft at `rev`, from that scene's still, then the worker joins them. `{ rev, maxUsd }`, `maxUsd` the total the seller was shown.
 * The board is claimed first (draft at `rev` -> `rendering`), so a second render of it is 409 and makes nothing; a check that fails after the claim puts it back to
 * draft. Checks, in order: 3 to 5 scenes; every scene's still made and not deleted or purged; the board's model or its enabled twin (lib/storyboard.ts clipModels);
 * the total not above `maxUsd` (409 with `estimateUsd`); then, under the caps lock, the daily clip cap for every clip at once and the monthly caps (429 with
 * `clipsToday`). Each clip is then a normal job (POST /api/jobs) of the board's clip batch (`params.batch` = the board id) on a copy of its still, ending on the next
 * scene's copy as its end frame where the model takes one (endsOnNextStill; the last scene has none); a clip the jobs route
 * refuses leaves its scene without one (the scene retry button), and a render that made no clip at all goes back to draft with that refusal.
 * An agent confirms the total once, in the claim's transaction (below); its clips then ask no confirm of their own, each held to its share of the total (runJob
 * `chargedUsd`: a clip whose price rose since is refused).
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

  // The checks after the claim, up to the price, on `q`; `usd` is what the caps and an agent's confirm count (a mock clip books 0 USD, see the ledger). An agent's
  // agreed price is its confirm (agentCharge answers confirm_stale), not `maxUsd`.
  const priced = async (q: Queryable, b: BoardRow) => {
    const n = b.scenes.length;
    if (n < STORYBOARD_MIN_SCENES || n > STORYBOARD_MAX_SCENES) return refuse(`Kịch bản cần từ ${STORYBOARD_MIN_SCENES} đến ${STORYBOARD_MAX_SCENES} cảnh.`, 400);
    const { images, refusal } = await sceneStills(q, b.scenes);
    if (refusal) return refusal;
    // The board's model, or the twin offered in its place (a disabled row moves to its enabled twin, as a custom app's Run does).
    const twins = (await q.query('select id from model_configs where id = $1 or twin_of = $1 or id = (select twin_of from model_configs where id = $1)', [b.model_id])).rows.map((r) => r.id as string);
    const { models } = await clipModels(q, b.aspect, fal);
    const model = models.find((m) => m.id === b.model_id) ?? models.find((m) => twins.includes(m.id));
    if (!model) return refuse(MODEL_OFF);
    const total = (Number(model.estimateUsd) * n).toFixed(4);
    if (!agent && Number(total) > maxUsd + 1e-9) return refuse(`Giá đã thay đổi: video này bây giờ khoảng $${Number(total).toFixed(2)}. Hãy kiểm tra lại giá.`, 409, { estimateUsd: total });
    return { n, images, model, usd: model.provider === 'mock' ? '0' : total };
  };
  const overCaps = async (tx: Queryable, n: number, usd: string): Promise<Response | null> => {
    // Under the lock a Run takes, so the slots counted here are not taken by another Run meanwhile; each clip's own Run takes it again (a parallel Run may still take a slot between).
    await tx.query(`select pg_advisory_xact_lock(hashtext('caps'))`);
    const clips = await dailyClips(tx, userId);
    const clipsToday = { used: clips.today, cap: clips.cap };
    if (clips.today + n > clips.cap) return refuse(clipsShort(n, clips.today, clips.cap), 429, { clipsToday });
    const cap = await checkCaps(tx, userId, usd, undefined, 'video');
    return cap ? refuse(CAP_MESSAGES[cap], 429, { clipsToday }) : null;
  };
  // Every scene is marked as being submitted until its clip's id is stored, so a retry from another tab waits for this render (clip route); a scene whose still another
  // request is still making (its fresh mark) holds the claim in the same statement, so no clip is made from the still it replaces.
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
    // An agent's caps, claim, price and confirm are one transaction, its locks in the order every Run takes them (caps, the board's row, the connection last). A dry
    // run, a stale price or any refusal rolls the claim back, so the board keeps its status and rev and the confirm is not spent: the resend of the same body can
    // still run. Only a send whose clips are then all refused (409 confirm_stale from a job whose price rose since) has spent it: a resend replays 201 with `{ id }`,
    // the board's id, and the agent reads the board (GET) to see what was made.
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

  // Each clip's id is stored on its scene as soon as the job exists, so a copy or a job that throws later never leaves a made (billable) clip without its scene.
  let made = 0;
  let firstRefusal: Response | undefined;
  // One copy of each still, made once: a clip on a model that takes an end frame ends on the next scene's copy, the one that clip starts from.
  const copies: ReturnType<typeof copyResult>[] = [];
  const copyOf = (i: number) => (copies[i] ??= copyResult(userId, g.workspaceId, images.get(b.scenes[i]!.imageJobId!)!.output_asset_id!));
  const ends = endsOnNextStill(model);
  try {
    for (const [i, s] of b.scenes.entries()) {
      const copy = await copyOf(i);
      const next = ends && i + 1 < n ? (await copyOf(i + 1)).asset : undefined;
      const res = copy.error
        ? copy.error
        : await runJob(request, {
            feature: 'video', modelId: model.id, prompt: s.motion, ratio: b.aspect, durationSec: model.durationSec, assetIds: [copy.asset.id], storeId: b.store_id,
            params: { batch: b.id, ...(next && { endAssetId: next.id }), ...(clipAudio(model.endpoint) && { audio: clipAudio(model.endpoint) }) },
          }, { chargedUsd: agent ? (model.provider === 'mock' ? '0' : model.estimateUsd) : undefined });
      if (res.status === 201) {
        await patchScene(pool, id, s.key, { clipJobId: ((await res.json()) as { id: string }).id }, ['submitting']);
        made++;
      } else firstRefusal ??= res;
    }
  } catch (e) {
    if (made === 0) await back(b, new Response(null));
    else await clearSubmitting(pool, id);
    throw e;
  }
  if (made === 0) return back(b, firstRefusal!);
  await clearSubmitting(pool, id);
  const saved = (
    await pool.query(`update storyboards set model_id = $2, duration_s = $3, rev = rev + 1 where id = $1 and status = 'rendering' returning ${BOARD_COLUMNS}`, [id, model.id, model.durationSec])
  ).rows[0] as BoardRow | undefined;
  return Response.json(await boardView(pool, saved ?? (await ownBoard(pool, id, userId, g.workspaceId))!, fal), { status: 201 });
}
