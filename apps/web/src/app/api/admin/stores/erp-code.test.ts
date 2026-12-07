// Store erp_code (owner decision, 2026-12-07): an Admin links a store to its VET ERP code; the store lists return it. Against a disposable database.
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const linkRoute = await import('./[id]/erp-code/route');
const adminStores = await import('./route');
const pickerStores = await import('../../stores/route');

const call = (cookie: string, path: string, method = 'GET', body?: unknown) =>
  new Request(`http://localhost${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
async function newUser(email: string, role: 'member' | 'admin') {
  await auth.api.createUser({ body: { email, name: email, password: 'correct-horse-battery', role } });
  const res = await auth.api.signInEmail({ body: { email, password: 'correct-horse-battery' }, asResponse: true });
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const codes = async () => Object.fromEntries((await pool.query('select id, erp_code from stores order by id')).rows.map((r) => [r.id, r.erp_code]));

let admin = '', member = '';
beforeAll(async () => {
  await pool.query(`insert into stores (id, name, code, workspace_id) values ('v-black', 'Black Voice', 'BV', 'ws_vet'), ('v-other', 'BLACK-VOICE', 'OT', 'ws_vet')`);
  admin = await newUser('admin@vet.test', 'admin');
  member = await newUser('member@vet.test', 'member');
});
afterAll(async () => {
  try { await pool.end(); } finally { await testDb.drop(); }
});

test('a member and a bad code are refused; nothing changes', async () => {
  expect((await linkRoute.PUT(call(member, '/api/admin/stores/v-black/erp-code', 'PUT', { erpCode: 'BLACK-VOICE' }), ctx('v-black'))).status).toBe(403);
  expect((await linkRoute.DELETE(call(member, '/api/admin/stores/v-black/erp-code', 'DELETE'), ctx('v-black'))).status).toBe(403);
  for (const erpCode of ['', ' ', 'BLACK VOICE', '-X', 'x'.repeat(65), 'HUÊ', 5, null]) {
    expect((await linkRoute.PUT(call(admin, '/api/admin/stores/v-black/erp-code', 'PUT', { erpCode }), ctx('v-black'))).status).toBe(400);
  }
  expect((await linkRoute.PUT(call(admin, '/api/admin/stores/nope/erp-code', 'PUT', { erpCode: 'A' }), ctx('nope'))).status).toBe(404);
  expect(await codes()).toEqual({ 'v-black': null, 'v-other': null });
});

test('an Admin links, again is unchanged, a taken code is 409, unlinks; audited; the lists carry erpCode', async () => {
  const r = await linkRoute.PUT(call(admin, '/api/admin/stores/v-black/erp-code', 'PUT', { erpCode: ' BLACK-VOICE ' }), ctx('v-black'));
  expect(await r.json()).toEqual({ id: 'v-black', erpCode: 'BLACK-VOICE', changed: true });
  expect(await (await linkRoute.PUT(call(admin, '/api/admin/stores/v-black/erp-code', 'PUT', { erpCode: 'BLACK-VOICE' }), ctx('v-black'))).json()).toMatchObject({ changed: false });
  const taken = await linkRoute.PUT(call(admin, '/api/admin/stores/v-other/erp-code', 'PUT', { erpCode: 'BLACK-VOICE' }), ctx('v-other'));
  expect(taken.status).toBe(409);
  expect(await taken.json()).toEqual({ error: 'erp_code_taken', storeId: 'v-black' });
  const lower = await linkRoute.PUT(call(admin, '/api/admin/stores/v-other/erp-code', 'PUT', { erpCode: 'black-voice' }), ctx('v-other'));
  expect(lower.status).toBe(409); // review-unify m5: one code whatever its case
  const list = await (await adminStores.GET(call(admin, '/api/admin/stores'))).json();
  expect(list.stores.map((s: { id: string; erpCode: string | null }) => [s.id, s.erpCode]).sort()).toEqual([['v-black', 'BLACK-VOICE'], ['v-other', null]]);
  const picker = await (await pickerStores.GET(call(member, '/api/stores'))).json();
  expect(picker.stores.find((s: { id: string }) => s.id === 'v-black').erpCode).toBe('BLACK-VOICE');
  expect(await (await linkRoute.DELETE(call(admin, '/api/admin/stores/v-black/erp-code', 'DELETE'), ctx('v-black'))).json()).toEqual({ id: 'v-black', erpCode: null, changed: true });
  const audit = (await pool.query(`select old_value, new_value from audit_entries where target = 'store:v-black' and action = 'store.erp_code' order by id`)).rows;
  expect(audit).toEqual([{ old_value: { erpCode: null }, new_value: { erpCode: 'BLACK-VOICE' } }, { old_value: { erpCode: 'BLACK-VOICE' }, new_value: { erpCode: null } }]);
});
