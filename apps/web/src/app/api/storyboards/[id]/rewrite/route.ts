import { withTransaction } from '@cvs/core/ledger';
import { STORYBOARD_QUEUE, storyboardSendOptions } from '@cvs/core/queue';
import { STORYBOARD_WRITES_PER_DAY } from '@cvs/core/storyboard';
import { agentCharge, agentPrecheck, agentReplayed } from '@/lib/agent-access';
import { type RouteContext, readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { boss } from '@/lib/queue';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { boardView, notFound, ownBoard, refuse, STALE, writesFull, writesToday } from '@/lib/storyboard';

/**
 * Has the AI write again: `{ rev, scene? }`. With `scene` (a key), that one scene of a draft, which keeps its image (marked stale when one was made) and redo count;
 * without, the whole board, of a draft or of a board whose write failed (the rewrite button). Each counts toward STORYBOARD_WRITES_PER_DAY (429 beyond). 409 unless the board
 * is in such a state at `rev`. The answer is the board, now `writing`. An agent confirms the write as on a new board (api/storyboards): estimate null, before the
 * board changes, and a resend replays 200 with `{ id }`, the board's id.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const body = (await readJson(request)) as { rev?: unknown; scene?: unknown } | null;
  if (!Number.isInteger(body?.rev) || (body!.scene !== undefined && typeof body!.scene !== 'string')) return refuse('Gửi rev và, nếu chỉ viết lại một cảnh, khoá của cảnh đó.', 400);
  const agent = await agentPrecheck(g, request, body);
  if (agent instanceof Response) return agent;
  const userId = g.session.user.id;
  const scene = body!.scene as string | undefined;
  const answer = await withTransaction(pool, async (tx): Promise<Response | null> => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('storyboard-write:' || $1))`, [userId]);
    const b = await ownBoard(tx, id, userId, g.workspaceId, true);
    if (!b) return notFound();
    if (b.rev !== body!.rev) return refuse(STALE);
    if (scene !== undefined ? b.status !== 'draft' || !b.scenes.some((s) => s.key === scene) : !(b.status === 'draft' || (b.status === 'failed' && !b.rendered_at))) {
      return refuse('Không viết lại được lúc này.');
    }
    if ((await writesToday(tx, userId)) >= STORYBOARD_WRITES_PER_DAY) return refuse(writesFull(STORYBOARD_WRITES_PER_DAY), 429);
    const charged = await agentCharge(tx, agent, null, { status: 200, body: { id } });
    if (charged) return charged;
    await tx.query(`update storyboards set status = 'writing', writing_scene = $2, error = null, rev = rev + 1, status_at = now() where id = $1`, [id, scene ?? null]);
    return null;
  });
  // A refusal under the lock may be a concurrent send of the same confirm that won it: that send's answer, replayed (agentReplayed).
  if (answer) return (await agentReplayed(pool, agent)) ?? answer;
  try {
    await (await boss()).send(STORYBOARD_QUEUE, { id, step: 'write' }, storyboardSendOptions({ id, step: 'write' }));
  } catch (e) {
    console.error(`Could not send storyboard ${id} to the queue:`, e);
    await pool.query(
      `update storyboards set status = case when writing_scene is null then 'failed' else 'draft' end, writing_scene = null, error = 'could not queue the write', rev = rev + 1, status_at = now()
        where id = $1 and status = 'writing'`,
      [id],
    );
    // The confirm is not spent, as for an analysis; the board moved on to a new rev, so the agent reads it and confirms again.
    if (agent?.confirm) await pool.query('delete from agent_confirms where nonce = $1', [agent.confirm.nonce]);
    return refuse('Chưa gửi được yêu cầu viết lại. Hãy thử lại.', 503);
  }
  return Response.json(await boardView(pool, (await ownBoard(pool, id, userId, g.workspaceId))!, await falBalance()));
}
