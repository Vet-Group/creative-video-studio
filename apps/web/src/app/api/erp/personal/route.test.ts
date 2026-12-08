import { randomBytes } from 'node:crypto';
import { ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';

const database = await createTestDatabase();
process.env.DATABASE_URL = database.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { pool, auth } = await import('@/lib/auth');
const { newPat, failHits } = await import('@/lib/agent-access');
const { guard } = await import('@/lib/session');
const { oauthConnection } = await import('@/app/api/agent-kind.testing');
const { GET: ready } = await import('./route');

const pat = newPat();
const alternate = newPat();
const ordinary = newPat();
const nativePassword = randomBytes(24).toString('hex');
let nativeUser = '';
let cookie = '';

const request = (token: string) => new Request('http://localhost/api/erp/personal', { headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  await pool.query(`insert into workspaces (id, name) values ($1, 'ERP personal')`, [ERP_PERSONAL_WORKSPACE]);
  await pool.query(`insert into users (id, email, name, role) values ($1, 'bridge@example.test', 'Bridge', 'member')`, [ERP_PERSONAL_USER]);
  await pool.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [ERP_PERSONAL_WORKSPACE, ERP_PERSONAL_USER]);
  nativeUser = (await auth.api.createUser({ body: { email: 'native@example.test', name: 'Native', password: nativePassword, role: 'member' } })).user.id;
  const signed = await auth.api.signInEmail({ body: { email: 'native@example.test', password: nativePassword }, asResponse: true });
  cookie = signed.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  for (const [row, user] of [[pat, ERP_PERSONAL_USER], [alternate, ERP_PERSONAL_USER], [ordinary, nativeUser]] as const) {
    await pool.query(`insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash) values ($1, $2, $3, 'pat', 'test', $4)`, [
      row.id, user, ERP_PERSONAL_WORKSPACE, row.hash,
    ]);
  }
  process.env.CVS_ERP_PERSONAL_TOKEN_ID = pat.id;
});

afterAll(async () => {
  await pool.end();
  await database.drop();
});

test('admits only the designated member PAT while all workspace invariants hold', async () => {
  expect((await ready(request(pat.token))).status).toBe(204);
  const refused = async (secret: string) => {
    failHits.clear();
    expect((await guard(request(secret), 'member')).error?.status).toBe(401);
  };
  await refused(alternate.token);
  const oauth = await oauthConnection(pool, { userId: ERP_PERSONAL_USER, workspaceId: ERP_PERSONAL_WORKSPACE });
  await refused(oauth.token);

  await pool.query(`update users set role = 'admin' where id = $1`, [ERP_PERSONAL_USER]);
  await refused(pat.token);
  await pool.query(`update users set role = 'member', system = true where id = $1`, [ERP_PERSONAL_USER]);
  await refused(pat.token);
  await pool.query(`update users set system = false where id = $1`, [ERP_PERSONAL_USER]);
  await pool.query(`update api_tokens set read_only = true where id = $1`, [pat.id]);
  await refused(pat.token);
  await pool.query(`update api_tokens set read_only = false where id = $1`, [pat.id]);

  await pool.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [ERP_PERSONAL_WORKSPACE, nativeUser]);
  await refused(pat.token);
  await refused(ordinary.token);
  const ui = await guard(new Request('http://localhost/api/jobs?mine=1', { headers: { cookie: `${cookie}; cvs_ws=${ERP_PERSONAL_WORKSPACE}` } }), 'member');
  expect(ui.workspaceId).toBe('ws_vet');
  await pool.query(`delete from workspace_members where workspace_id = $1 and user_id = $2`, [ERP_PERSONAL_WORKSPACE, nativeUser]);
  expect((await ready(request(pat.token))).status).toBe(204);

  await pool.query(`update api_tokens set revoked_at = now() where id = $1`, [pat.id]);
  await refused(pat.token);
});
