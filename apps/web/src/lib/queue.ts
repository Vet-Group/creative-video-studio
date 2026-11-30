// The pg-boss client the route handlers use to enqueue; the worker is the only consumer.
import { ANALYZE_QUEUE, ANALYZE_QUEUE_OPTIONS, COMPRESS_QUEUE, COMPRESS_QUEUE_OPTIONS, REFRAME_QUEUE, REFRAME_QUEUE_OPTIONS, REMAKE_QUEUE, REMAKE_QUEUE_OPTIONS, STORYBOARD_QUEUE, STORYBOARD_QUEUE_OPTIONS, SUGGEST_QUEUE, SUGGEST_QUEUE_OPTIONS, VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS } from '@cvs/core/queue';
import { databaseUrl } from '@cvs/db/client';
import { PgBoss } from 'pg-boss';
import { reaAnalyzeEnabled } from './analyze';
import { reaRemakeEnabled } from './remake';

// One client per server process; dev reloads keep it on globalThis.
const g = globalThis as unknown as { cvsBoss?: Promise<PgBoss> };

async function start(): Promise<PgBoss> {
  // The worker supervises and schedules; a second supervisor here only scans pg-boss's tables again.
  const b = new PgBoss({ connectionString: databaseUrl(), max: 2, supervise: false, schedule: false });
  b.on('error', (e) => console.error('pg-boss:', e));
  await b.start();
  await b.createQueue(VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS);
  await b.createQueue(SUGGEST_QUEUE, SUGGEST_QUEUE_OPTIONS);
  await b.createQueue(COMPRESS_QUEUE, COMPRESS_QUEUE_OPTIONS);
  await b.createQueue(REFRAME_QUEUE, REFRAME_QUEUE_OPTIONS);
  await b.createQueue(STORYBOARD_QUEUE, STORYBOARD_QUEUE_OPTIONS);
  if (reaAnalyzeEnabled()) await b.createQueue(ANALYZE_QUEUE, ANALYZE_QUEUE_OPTIONS);
  if (reaRemakeEnabled()) await b.createQueue(REMAKE_QUEUE, REMAKE_QUEUE_OPTIONS);
  return b;
}

export function boss(): Promise<PgBoss> {
  if (!g.cvsBoss) {
    g.cvsBoss = start().catch((e) => {
      g.cvsBoss = undefined;
      throw e;
    });
  }
  return g.cvsBoss;
}

export async function stopBoss(): Promise<void> {
  const b = await g.cvsBoss;
  g.cvsBoss = undefined;
  await b?.stop({ graceful: false });
}
