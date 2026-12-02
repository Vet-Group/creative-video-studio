// Integration test of GET /api/admin/queues against a disposable database on the compose Postgres (`pnpm services:up`).
import { randomBytes } from 'node:crypto';
import { VIDEO_QUEUE } from '@cvs/core/queue';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const { boss, stopBoss } = await import('@/lib/queue');
const { GET } = await import('./queues/route');

const PASSWORD = 'correct-horse-battery';

async function newUser(email: string, role: 'member' | 'admin') {
  const id = (await auth.api.createUser({ body: { email, name: email, password: PASSWORD, role } })).user.id;
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  return { id, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}

const call = (cookie: string | undefined) => new Request('http://localhost/api/admin/queues', { headers: cookie ? { cookie } : {} });

interface Queue {
  name: string;
  queued: number;
  ready: number;
  deferred: number;
  active: number;
  failed: number;
  total: number;
  paused: boolean;
}
let admin: Awaited<ReturnType<typeof newUser>>;
let member: Awaited<ReturnType<typeof newUser>>;
const queues = async () => {
  const res = await GET(call(admin.cookie));
  expect(res.status).toBe(200);
  return ((await res.json()) as { queues: Queue[] }).queues;
};

beforeAll(async () => {
  admin = await newUser('admin@example.test', 'admin');
  member = await newUser('member@example.test', 'member');
});

afterAll(async () => {
  try {
    await stopBoss();
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

describe('GET /api/admin/queues', () => {
  test('answers 401 without a session and 403 to a Member', async () => {
    expect((await GET(call(undefined))).status).toBe(401);
    expect((await GET(call(member.cookie))).status).toBe(403);
  });

  test('lists the queues by name with their counts, and sees a job that is sent', async () => {
    const before = (await queues()).find((q) => q.name === VIDEO_QUEUE);
    expect(before).toEqual({ name: VIDEO_QUEUE, queued: 0, ready: 0, deferred: 0, active: 0, failed: 0, total: 0, paused: false });
    const all = await queues();
    expect(all.map((q) => q.name)).toEqual([...all.map((q) => q.name)].sort());

    await (await boss()).send(VIDEO_QUEUE, { jobId: 'q1' });
    await (await boss()).send(VIDEO_QUEUE, { jobId: 'q2' }, { startAfter: 3600 });
    await (await boss()).supervise(VIDEO_QUEUE); // the counts are a cache the worker's supervisor refreshes about every minute; do it now
    const after = (await queues()).find((q) => q.name === VIDEO_QUEUE)!;
    expect(after).toMatchObject({ queued: 2, ready: 1, deferred: 1, active: 0, total: 2 });
  });
});
