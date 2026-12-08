// GET /api/jobs?stores=: a workspace owner's (or an Admin's) list of every member's jobs in some stores (a team lead's tool, the VET ERP module).
import { randomBytes } from 'node:crypto';
import { ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const { GET } = await import('./route');
const { GET: library } = await import('@/app/api/library/route');
const { modelStats, runTimes } = await import('@/lib/model-scores');

const PASSWORD = 'correct-horse-battery';
const ids: Record<'lead' | 'seller' | 'other' | 'admin', string> = { lead: '', seller: '', other: '', admin: '' };
const cookies: Record<keyof typeof ids, string> = { lead: '', seller: '', other: '', admin: '' };

async function signIn(email: string) {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

type Listed = { queue?: { queued: number; running: number }; jobs: { id: string; storeId: string | null; creator?: { id: string; name: string } }[] };
const list = async (who: keyof typeof ids, query: string) => {
  const res = await GET(new Request(`http://localhost/api/jobs?${query}`, { headers: { cookie: cookies[who] } }));
  return { status: res.status, body: (await res.json()) as Listed & { error?: string } };
};

beforeAll(async () => {
  for (const [key, role] of [['lead', 'member'], ['seller', 'member'], ['other', 'member'], ['admin', 'admin']] as const) {
    const email = `${key}@example.test`;
    ids[key] = (await auth.api.createUser({ body: { email, name: key, password: PASSWORD, role } })).user.id;
    cookies[key] = await signIn(email);
  }
  await pool.query(`update workspace_members set role = 'owner' where user_id = $1 and workspace_id = 'ws_vet'`, [ids.lead]);
  await pool.query(`insert into workspaces (id, name) values ('ws_partner', 'Partner')`);
  await pool.query(`insert into stores (id, name, code, workspace_id) values ('st-a', 'A', 'A', 'ws_vet'), ('st-b', 'B', 'B', 'ws_vet'), ('st-p', 'P', 'P', 'ws_partner')`);
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
     values ('m', 'mock', 'x', 'M', '{9:16}', '{5}', 4, '720p', 0.1, '{}', true)`,
  );
  const jobs: [string, string, string | null, string, number, boolean][] = [
    ['j1', ids.seller, 'st-a', 'ws_vet', 1, false],
    ['j2', ids.other, 'st-a', 'ws_vet', 2, false],
    ['j3', ids.seller, 'st-b', 'ws_vet', 3, false],
    ['j4', ids.other, null, 'ws_vet', 4, false],
    ['j5', ids.seller, 'st-a', 'ws_vet', 5, true],
    ['j6', ids.lead, 'st-a', 'ws_vet', 6, false],
    ['j7', ids.other, 'st-p', 'ws_partner', 7, false],
  ];
  for (const [id, user, store, ws, mins, deleted] of jobs)
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, created_at, workspace_id, store_id, deleted_at)
       values ($1, $2, 'team-unassigned', 'm', 'mock', 'p', '9:16', 5, '{}', 'succeeded', now() - make_interval(mins => $3), $4, $5, case when $6 then now() end)`,
      [id, user, mins, ws, store, deleted],
    );
});

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

describe('GET /api/jobs?stores', () => {
  test('a workspace owner sees every member\'s live jobs of those stores, newest first, with the creator and the store', async () => {
    const { status, body } = await list('lead', 'stores=st-a');
    expect(status).toBe(200);
    expect(body.jobs.map((j) => [j.id, j.storeId, j.creator?.name])).toEqual([['j1', 'st-a', 'seller'], ['j2', 'st-a', 'other'], ['j6', 'st-a', 'lead']]);
    expect((await list('lead', 'stores=st-a,st-b')).body.jobs.map((j) => j.id)).toEqual(['j1', 'j2', 'j3', 'j6']);
  });

  test('another workspace\'s store lists nothing', async () => {
    expect((await list('lead', 'stores=st-p')).body.jobs).toEqual([]);
  });

  test('pages on from any listed job with before', async () => {
    expect((await list('lead', 'stores=st-a&before=j2')).body.jobs.map((j) => j.id)).toEqual(['j6']);
  });

  test('an Admin may list too', async () => {
    expect((await list('admin', 'stores=st-b')).body.jobs.map((j) => j.id)).toEqual(['j3']);
  });

  test('a member who is not an owner is refused', async () => {
    const { status, body } = await list('seller', 'stores=st-a');
    expect([status, body.error]).toEqual([403, 'forbidden']);
  });

  test('a bad list, or with ?mine, is refused', async () => {
    expect((await list('lead', 'stores=')).status).toBe(400);
    expect((await list('lead', 'stores=a%20b')).status).toBe(400);
    expect((await list('lead', `stores=${Array.from({ length: 51 }, (_, i) => `s${i}`).join(',')}`)).status).toBe(400);
    expect((await list('lead', 'mine&stores=st-a')).status).toBe(400);
    expect((await list('lead', '')).body.error).toBe('only ?mine or ?stores is supported');
  });

  test('narrows the visible jobs before pagination and requires an authorized cursor', async () => {
    expect((await list('lead', 'stores=st-a&ids=j1,j3,j6,j7')).body.jobs.map((j) => j.id)).toEqual(['j1', 'j6']);
    expect((await list('lead', 'stores=st-a&ids=j1,j6&before=j1')).body.jobs.map((j) => j.id)).toEqual(['j6']);
    expect((await list('lead', 'stores=st-a&ids=j1,j6&before=j2')).body.jobs).toEqual([]);
    expect((await list('other', 'mine&ids=j1,j4')).body.jobs.map((j) => j.id)).toEqual(['j4']);
    expect((await list('lead', 'stores=st-a&ids=')).body.jobs).toEqual([]);
    expect((await list('lead', 'stores=st-a&ids=j1&ids=j2')).status).toBe(400);
  });

  test('narrows the library and its unmarked count to the ID set', async () => {
    for (const job of ['j1', 'j2', 'j6']) {
      await pool.query(
        `insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id)
         values ($1, $2, 'output', $1, 'clip.mp4', 'video/mp4', 1, 'ws_vet')`,
        [`o-${job}`, ids.seller],
      );
      await pool.query('update jobs set output_asset_id = $1 where id = $2', [`o-${job}`, job]);
    }
    const response = await library(new Request('http://localhost/api/library?ids=j6,j7', { headers: { cookie: cookies.admin } }));
    expect(response.headers.get('x-cvs-job-filter')).toBe('1');
    const body = await response.json();
    expect(body.clips.map((clip: { id: string }) => clip.id)).toEqual(['j6']);
    expect(body.creators.map((creator: { id: string }) => creator.id)).toEqual([ids.lead]);
    expect(body.unmarked).toBe(1);
    expect(body.hasMore).toBe(false);
  });


  test('excludes ERP personal jobs from the shared queue and model statistics', async () => {
    await pool.query('insert into workspaces (id, name) values ($1, $2)', [ERP_PERSONAL_WORKSPACE, 'ERP personal']);
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, feature, aspect, duration_s, input_asset_ids, status, workspace_id, started_at, finished_at)
       select 'erp-' || i, $1, 'team-unassigned', 'm', 'mock', 'p', 'video', '9:16', 5, '{}',
              case when i <= 3 then 'succeeded' else 'queued' end, $2, now() - interval '5 seconds', now()
       from generate_series(1,4) i`,
      [ids.other, ERP_PERSONAL_WORKSPACE],
    );
    expect((await list('seller', 'mine')).body.queue).toEqual({ queued: 0, running: 0 });
    expect((await modelStats('video')).get('m')?.ok).toBe(7);
    expect((await runTimes('video')).has('m')).toBe(false);
  });

  test('?mine is unchanged: the caller\'s own jobs, now with their store and no creator', async () => {
    const { body } = await list('seller', 'mine');
    expect(body.jobs.map((j) => [j.id, j.storeId, j.creator])).toEqual([['j1', 'st-a', undefined], ['j3', 'st-b', undefined]]);
  });
});
