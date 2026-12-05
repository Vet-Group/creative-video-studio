import { randomUUID } from 'node:crypto';
import { withTransaction } from '@cvs/core/ledger';
import { STORYBOARD_QUEUE, storyboardSendOptions } from '@cvs/core/queue';
import { STORYBOARD_IDEA_MAX, STORYBOARD_WRITES_PER_DAY } from '@cvs/core/storyboard';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { readableAsset, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { storeAllowed } from '@/lib/billing';
import { boss } from '@/lib/queue';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { clipModels, refuse, sceneImageModel, STORYBOARD_ASPECTS, writesFull, writesToday } from '@/lib/storyboard';

const PAGE = 20;

/** The caller's boards of the active workspace, newest first, PAGE at a time (`before=<board id>` pages on from that board): `{ boards, next }`, `next` the cursor or null. */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const before = new URL(request.url).searchParams.get('before');
  const { rows } = await pool.query(
    `select id, idea, aspect, status, scenes, output_asset_id, created_at,
            (select j.output_asset_id from jobs j where j.id = scenes->0->>'imageJobId' and j.status = 'succeeded' and j.deleted_at is null and j.purged_at is null) as still_asset_id
       from storyboards
      where user_id = $1 and workspace_id = $2 and deleted_at is null
        and ($3::text is null or (created_at, id) < (select b.created_at, b.id from storyboards b where b.id = $3 and b.user_id = $1))
      order by created_at desc, id desc limit ${PAGE + 1}`,
    [g.session.user.id, g.workspaceId, before],
  );
  const boards = rows.slice(0, PAGE).map((r) => ({ id: r.id, idea: r.idea, aspect: r.aspect, status: r.status, scenes: r.scenes.length, outputAssetId: r.output_asset_id, stillAssetId: r.still_asset_id, createdAt: r.created_at }));
  return Response.json({ boards, next: rows.length > PAGE ? boards.at(-1)!.id : null });
}

/**
 * Starts a board: `{ idea, productAssetId, aspect, modelId? }`, the seller's idea (1 to STORYBOARD_IDEA_MAX characters), one of their own product photos, the shape and an
 * optional clip model (default: the cheapest with sound for the shape, lib/storyboard.ts clipModels). The board takes the photo's shelf product name and store (while the
 * caller may still pick that store, lib/billing.ts) and is written on the worker (`writing`, then `draft`). 201 with its id; 429 beyond STORYBOARD_WRITES_PER_DAY writes today.
 * The write is a paid LLM call with no upfront price, so an agent confirms it as an analysis (api/analyses): estimate null, and a resend replays the board's id.
 */
export async function POST(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const b = (await readJson(request)) as { idea?: unknown; productAssetId?: unknown; aspect?: unknown; modelId?: unknown } | null;
  const agent = await agentPrecheck(g, request, b);
  if (agent instanceof Response) return agent;
  const idea = typeof b?.idea === 'string' ? b.idea.trim() : '';
  if (idea.length < 1 || idea.length > STORYBOARD_IDEA_MAX) return refuse(`Hãy viết ý tưởng từ 1 đến ${STORYBOARD_IDEA_MAX} ký tự.`, 400);
  if (typeof b?.productAssetId !== 'string') return refuse('Hãy chọn một ảnh sản phẩm.', 400);
  if (typeof b.aspect !== 'string' || !(STORYBOARD_ASPECTS as readonly string[]).includes(b.aspect)) return refuse(`Tỉ lệ phải là ${STORYBOARD_ASPECTS.join(', ')}.`, 400);
  if (b.modelId !== undefined && typeof b.modelId !== 'string') return refuse('Mô hình không đúng.', 400);
  const userId = g.session.user.id;
  const found = await readableAsset(g.session, g.workspaceId, b.productAssetId);
  if (found.error) return found.error;
  if (found.asset.ownerId !== userId || found.asset.kind !== 'input' || !found.asset.mime.startsWith('image/')) return refuse('Ảnh sản phẩm phải là một ảnh bạn đã tải lên.', 400);
  const fal = await falBalance();
  const { models, defaultId } = await clipModels(pool, b.aspect, fal);
  const model = models.find((m) => m.id === (b.modelId ?? defaultId));
  if (!model) return refuse(b.modelId === undefined ? 'Chưa có mô hình video nào làm được tỉ lệ này.' : 'Mô hình đang tắt.');
  if (!(await sceneImageModel(pool, b.aspect, fal))) return refuse('Chưa có mô hình ảnh nào làm được tỉ lệ này.');
  const id = randomUUID();
  const full = await withTransaction(pool, async (tx): Promise<boolean | Response> => {
    // One write at a time per member, so two boards started together cannot both take the day's last write.
    await tx.query(`select pg_advisory_xact_lock(hashtext('storyboard-write:' || $1))`, [userId]);
    if ((await writesToday(tx, userId)) >= STORYBOARD_WRITES_PER_DAY) return true;
    const charged = await agentCharge(tx, agent, null, { status: 201, body: { id } });
    if (charged) return charged;
    // The shelf product the photo belongs to names the product for the writer, and its store goes with the board while the caller may still pick it.
    await tx.query(
      `insert into storyboards (id, image_batch, user_id, team_id, store_id, workspace_id, product_asset_id, product_name, idea, aspect, model_id, duration_s, api_token_id)
       select $1, $2, $3, u.team_id, p.store_id, $4, $5, p.name, $6, $7, $8, $9, $10
         from users u left join lateral (
           select p.name, case when p.store_id is null or exists (select 1 from stores s where s.id = p.store_id and ${storeAllowed('s', '$3')}) then p.store_id end as store_id
             from products p where p.user_id = $3 and p.workspace_id = $4 and $5 = any(p.asset_ids) order by p.created_at desc limit 1
         ) p on true
        where u.id = $3`,
      [id, randomUUID(), userId, g.workspaceId, b.productAssetId, idea, b.aspect, model.id, model.durationSec, g.session.agent?.tokenId ?? null],
    );
    return false;
  });
  if (full instanceof Response) return full;
  // The day's last write taken under the lock may be a concurrent send of the same confirm that won it: that send's answer, replayed (agentReplayed).
  if (full) return (await agentReplayed(pool, agent)) ?? refuse(writesFull(STORYBOARD_WRITES_PER_DAY), 429);
  try {
    await (await boss()).send(STORYBOARD_QUEUE, { id, step: 'write' }, storyboardSendOptions({ id, step: 'write' }));
  } catch (e) {
    // A failed send must not leave the board 'writing' for the reconcile loop to close ten minutes later: fail it so the caller tries again now.
    console.error(`Could not send storyboard ${id} to the queue:`, e);
    await pool.query(`update storyboards set status = 'failed', error = 'could not queue the write', rev = rev + 1, status_at = now() where id = $1 and status = 'writing'`, [id]);
    if (agent?.confirm) await pool.query('delete from agent_confirms where nonce = $1', [agent.confirm.nonce]); // the same confirm may be sent again, as for an analysis
    return refuse('Chưa gửi được yêu cầu viết kịch bản. Hãy thử lại.', 503);
  }
  return Response.json({ id }, { status: 201 });
}
