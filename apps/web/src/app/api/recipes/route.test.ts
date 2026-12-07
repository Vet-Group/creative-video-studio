// GET /api/recipes: the app options and one job's prompt for a client that is not a page (the VET ERP module). Reads only.
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const { GET } = await import('./route');

let cookie = '';
const get = (query = '', withCookie = true) => GET(new Request(`http://localhost/api/recipes${query}`, { headers: withCookie ? { cookie } : {} }));

beforeAll(async () => {
  await auth.api.createUser({ body: { email: 'r@example.test', name: 'R', password: 'correct-horse-battery', role: 'member' } });
  const res = await auth.api.signInEmail({ body: { email: 'r@example.test', password: 'correct-horse-battery' }, asResponse: true });
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
});

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

test('lists the apps with their slots and the option lists', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  const body = (await res.json()) as { apps: { feature: string; slots: unknown[] }[]; options: Record<string, unknown[]> };
  expect(body.apps.length).toBeGreaterThan(0);
  expect(body.apps.every((a) => typeof a.feature === 'string' && Array.isArray(a.slots))).toBe(true);
  expect(body.options.colors?.length).toBeGreaterThan(0);
});

test('answers the prompt of a Marketing Studio job', async () => {
  const res = await get(`?spec=${encodeURIComponent(JSON.stringify({ feature: 'marketing', marketing: { brief: 'a red mug' } }))}`);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { prompt: string }).prompt).toContain('a red mug');
});

test('refuses a spec that is not JSON or has no feature, and a caller not signed in', async () => {
  expect((await get('?spec=nope')).status).toBe(400);
  expect((await get(`?spec=${encodeURIComponent('{}')}`)).status).toBe(400);
  expect((await get('', false)).status).toBe(401);
});
