import { randomBytes } from 'node:crypto';
import { reserve, settle, withTransaction } from '@cvs/core/ledger';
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
const { GET: listJobs } = await import('@/app/api/jobs/route');
const { DELETE: deleteClip } = await import('@/app/api/jobs/[id]/route');
const { GET: library } = await import('@/app/api/library/route');

const pat = newPat();
const alternate = newPat();
const unlisted = newPat();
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
  for (const [row, user] of [[pat, ERP_PERSONAL_USER], [alternate, ERP_PERSONAL_USER], [unlisted, ERP_PERSONAL_USER], [ordinary, nativeUser]] as const) {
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

test('reconciles the final cost after a completed clip is deleted', async () => {
  const id = 'erp-completed';
  const output = 'erp-completed-video';
  await pool.query(
    `insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id)
     values ($1, $2, 'output', 'a.mp4', 'a.mp4', 'video/mp4', 1, $3)`,
    [output, ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE],
  );
  await pool.query(
    `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, workspace_id)
     values ($1, $2, 'team-unassigned', 'kling-o3-pro', 'fal', 'Product clip', '9:16', 5, '{}', 'queued', $3),
            ('erp-pending', $2, 'team-unassigned', 'kling-o3-pro', 'fal', 'Product clip', '9:16', 5, '{}', 'queued', $3),
            ('native-completed', $4, 'team-unassigned', 'kling-o3-pro', 'fal', 'Product clip', '9:16', 5, '{}', 'succeeded', 'ws_vet')`,
    [id, ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE, nativeUser],
  );
  await withTransaction(pool, async (tx) => {
    expect(await reserve(tx, id, '0.34')).toBe(true);
    expect(await reserve(tx, 'erp-pending', '0.34')).toBe(true);
  });
  await pool.query("update jobs set status = 'running' where id = $1", [id]);
  expect(await settle(pool, id, { status: 'succeeded', costUsd: '0.48', outputAssetId: output, posterAssetId: null })).toBe(true);

  const headers = { authorization: `Bearer ${pat.token}` };
  const path = 'http://localhost/api/jobs';
  const remove = (headers: HeadersInit) => deleteClip(
    new Request(`${path}/${id}?personal=1`, { method: 'DELETE', headers }),
    { params: Promise.resolve({ id }) },
  );
  const plan = await remove(headers);
  expect(plan.status).toBe(428);
  const { confirmToken } = await plan.json();
  const deleted = await remove({ ...headers, 'x-cvs-confirm': confirmToken });
  expect(deleted.status).toBe(200);

  const jobs = await listJobs(new Request(`${path}?mine=1&ids=${id},erp-pending&personal=1`, { headers }));
  const { jobs: visible } = await jobs.json();
  expect(visible.map((job: { id: string }) => job.id)).toEqual(['erp-pending']);
  expect(visible[0]).not.toHaveProperty('settledUsd');
  const clips = await library(new Request(`http://localhost/api/library?ids=${id}&personal=1`, { headers }));
  expect((await clips.json()).clips).toEqual([]);

  const settlement = `${path}?mine=1&ids=${id},erp-pending,native-completed,missing&personal=1&settle=1`;
  const receipt = await listJobs(new Request(settlement, { headers }));
  expect(receipt.status).toBe(200);
  expect(receipt.headers.get('X-CVS-Job-Settlement')).toBe('1');
  expect(await receipt.json()).toEqual({ jobs: [{ id, settledUsd: '0.4800' }] });
  expect((await listJobs(new Request(settlement, { headers: { cookie } }))).status).toBe(403);
  expect((await listJobs(new Request(`${path}?mine=1&personal=1&settle=1`, { headers }))).status).toBe(400);
});

test('admits every PAT of a comma-separated designation (one per ERP environment) and nothing else', async () => {
  const designated = process.env.CVS_ERP_PERSONAL_TOKEN_ID;
  try {
    process.env.CVS_ERP_PERSONAL_TOKEN_ID = ` ${pat.id}, ${alternate.id} ,`;
    expect((await ready(request(pat.token))).status).toBe(204);
    expect((await ready(request(alternate.token))).status).toBe(204);
    // A third PAT of the same reserved account and workspace is refused only because the list leaves it out:
    // the same PAT passes once it is listed.
    failHits.clear();
    expect((await guard(request(unlisted.token), 'member')).error?.status).toBe(401);
    process.env.CVS_ERP_PERSONAL_TOKEN_ID = `${pat.id},${unlisted.id}`;
    expect((await ready(request(unlisted.token))).status).toBe(204);
    process.env.CVS_ERP_PERSONAL_TOKEN_ID = ' , ';
    failHits.clear();
    expect((await guard(request(pat.token), 'member')).error?.status).toBe(401);
  } finally {
    process.env.CVS_ERP_PERSONAL_TOKEN_ID = designated;
  }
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
