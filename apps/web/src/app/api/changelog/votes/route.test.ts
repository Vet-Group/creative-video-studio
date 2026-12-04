// Votes on changelog entries against the real route handler and a disposable database on the compose Postgres (`pnpm services:up`).
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, expect, test } from 'vitest';
import { CHANGELOG } from '@/lib/changelog';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const route = await import('./route');

const PASSWORD = 'correct-horse-battery';
let seq = 0;

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

async function user(role: 'member' | 'admin' = 'member') {
  const email = `v${++seq}@example.test`;
  await auth.api.createUser({ body: { email, name: `Name ${seq}`, role, password: PASSWORD, data: { emailVerified: true } } });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const headers = (cookie: string) => ({ cookie, origin: 'http://localhost', 'content-type': 'application/json' });
const put = (cookie: string, body: unknown) => route.PUT(new Request('http://localhost/api/changelog/votes', { method: 'PUT', headers: headers(cookie), body: JSON.stringify(body) }));
const get = async (cookie: string) => (await route.GET(new Request('http://localhost/api/changelog/votes', { headers: headers(cookie) }))).json();

const member = CHANGELOG.find((e) => e.audience === 'all')!;
const adminOnly = CHANGELOG.find((e) => e.audience === 'admin');

test('a member votes once per entry, changes or takes back the vote, and only an Admin sees the counts', async () => {
  const a = await user();
  const b = await user();
  const admin = await user('admin');
  expect((await put(a, { at: member.at, vote: 1 })).status).toBe(200);
  expect((await put(a, { at: member.at, vote: 1 })).status).toBe(200); // the same vote again stays one row
  expect((await put(b, { at: member.at, vote: -1 })).status).toBe(200);
  expect(await get(a)).toEqual({ mine: { [member.at]: 1 } });
  expect((await get(admin)).counts[member.at]).toEqual({ up: 1, down: 1 });
  await put(a, { at: member.at, vote: -1 });
  expect((await get(admin)).counts[member.at]).toEqual({ up: 0, down: 2 });
  await put(a, { at: member.at, vote: 0 });
  expect(await get(a)).toEqual({ mine: {} });
  expect((await get(admin)).counts[member.at]).toEqual({ up: 0, down: 1 });
});

test('a vote names an entry the member can see, with 1, -1 or 0', async () => {
  const a = await user();
  expect((await put(a, { at: '2020-01-01T00:00:00+07:00', vote: 1 })).status).toBe(400);
  expect((await put(a, { at: member.at, vote: 2 })).status).toBe(400);
  expect((await put(a, { at: member.at })).status).toBe(400);
  if (adminOnly) expect((await put(a, { at: adminOnly.at, vote: 1 })).status).toBe(400);
  expect((await route.GET(new Request('http://localhost/api/changelog/votes'))).status).toBe(401);
});

test('an Admin signed in as a member cannot vote in their name', async () => {
  const a = await user();
  const admin = await user('admin');
  const adminId = (await pool.query('select id from users where role = $1 order by created_at desc limit 1', ['admin'])).rows[0].id;
  const token = decodeURIComponent(a.match(/better-auth\.session_token=([^;]+)/)![1]!).split('.')[0];
  await pool.query('update users set can_impersonate = true where id = $1', [adminId]);
  await pool.query('update sessions set impersonated_by = $1 where token = $2', [adminId, token]);
  const before = (await get(admin)).counts[member.at];
  const res = await put(a, { at: member.at, vote: 1 });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: 'not_allowed_while_impersonating' });
  expect((await get(admin)).counts[member.at]).toEqual(before);
});
