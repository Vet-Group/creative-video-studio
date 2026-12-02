import { boss } from '@/lib/queue';
import { guard } from '@/lib/session';

/**
 * Admin: the Queues page. Each pg-boss queue with its job counts (read-only). `queued` is everything waiting: `ready` to run now plus `deferred` (start time ahead)
 * and the few that wait on a parent job. `failed` is the rolling count of recent failures pg-boss still keeps, and `total` every job it stores for the queue.
 */
export async function GET(request: Request) {
  const g = await guard(request, 'admin');
  if (g.error) return g.error;
  const rows = await (await boss()).getQueues();
  const queues = rows
    .map((q) => ({ name: q.name, queued: q.queuedCount, ready: q.readyCount, deferred: q.deferredCount, active: q.activeCount, failed: q.failedCount, total: q.totalCount, paused: q.paused }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return Response.json({ queues });
}
