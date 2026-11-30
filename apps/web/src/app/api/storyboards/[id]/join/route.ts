import { STORYBOARD_QUEUE, storyboardSendOptions } from '@cvs/core/queue';
import { effectiveClips } from '@cvs/core/storyboard';
import type { RouteContext } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { boss } from '@/lib/queue';
import { falBalance } from '@/lib/provider-credit';
import { guard } from '@/lib/session';
import { boardView, joinBlocker, notFound, ownBoard, refuse, STALE } from '@/lib/storyboard';

/**
 * The join-again button: joins again the clips of a board whose join failed, once every scene's effective clip succeeded and is still there (409 with the reason otherwise). The
 * board goes back to `joining` and the worker's join runs; a lost send is sent again by the reconcile loop.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const id = (await params).id;
  const b = await ownBoard(pool, id, g.session.user.id, g.workspaceId);
  if (!b) return notFound();
  if (b.status !== 'failed' || !b.rendered_at) return refuse('Chỉ ghép lại được khi lần ghép trước bị lỗi.');
  const blocker = joinBlocker((await effectiveClips(pool, id)).clips);
  if (blocker) return refuse(blocker);
  const { rowCount } = await pool.query(`update storyboards set status = 'joining', attempts = 0, error = null, finished_at = null, status_at = now() where id = $1 and status = 'failed'`, [id]);
  if (!rowCount) return refuse(STALE);
  try {
    await (await boss()).send(STORYBOARD_QUEUE, { id, step: 'join' }, storyboardSendOptions({ id, step: 'join' }));
  } catch (e) {
    console.error(`Could not send the join of storyboard ${id}; the reconcile loop sends it again:`, e);
  }
  return Response.json(await boardView(pool, { ...b, status: 'joining', error: null }, await falBalance()));
}
