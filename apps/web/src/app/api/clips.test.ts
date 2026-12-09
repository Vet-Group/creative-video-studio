// Integration test of the M.4 backend (tray, Library, job detail, verdict, delete, model picker, download name) against a disposable
// database and bucket on the compose Postgres and MinIO (`pnpm services:up`).
import { randomBytes } from 'node:crypto';
import { DeleteBucketCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createTestDatabase } from '@cvs/db/testing';
import { itemLabel, JOB_APPS } from '@/lib/apps';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';
process.env.S3_BUCKET = `cvs-test-${randomBytes(6).toString('hex')}`;

const { auth, pool } = await import('@/lib/auth');
const { bestClips, downloadName } = await import('@/lib/clips');
const { bookLlm } = await import('@cvs/core/ledger');
const { checkCaps } = await import('@cvs/core/limits');
const { bucketName, ensureBucket, putObject, s3 } = await import('@/lib/storage');
const { GET: GET_MINE } = await import('./jobs/route');
const { GET: GET_JOB, DELETE: DELETE_JOB } = await import('./jobs/[id]/route');
const { POST: RESTORE_JOB } = await import('./jobs/[id]/restore/route');
const { PUT: PUT_VERDICT } = await import('./jobs/[id]/verdict/route');
const { PUT: PUT_FAVORITE } = await import('./jobs/[id]/favorite/route');
const { GET: GET_EXAMPLE, PUT: PUT_EXAMPLE, DELETE: DELETE_EXAMPLE } = await import('./jobs/[id]/example/route');
const { GET: GET_LIBRARY } = await import('./library/route');
const { GET: GET_EXAMPLES, PUT: PUT_EXAMPLES } = await import('./examples/route');
const { GET: GET_MODELS } = await import('./models/route');
const { GET: GET_ASSET } = await import('./assets/[id]/route');
const { GET: GET_CONTENT } = await import('./assets/[id]/content/route');
const { GET: GET_DOWNLOAD } = await import('./assets/[id]/download/route');

const PASSWORD = 'correct-horse-battery';
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string, cookie?: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://localhost${path}`, { ...init, headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json', ...init.headers } });

async function signIn(email: string): Promise<string> {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function newUser(email: string, name: string, role: 'member' | 'admin' = 'member') {
  const id = (await auth.api.createUser({ body: { email, name, password: PASSWORD, role } })).user.id;
  return { id, cookie: await signIn(email) };
}

interface ClipOptions { id?: string; createdAt?: string; aspect?: '9:16' | '1:1'; model?: string; inputs?: string[]; final?: boolean; status?: string; storeId?: string }
let seq = 0;
/** A Library clip (or, with another status, a job) of the user: video and poster assets, the job and its ledger rows. */
async function clip(userId: string, o: ClipOptions = {}): Promise<string> {
  const id = o.id ?? `clip-${++seq}-${randomBytes(4).toString('hex')}`;
  const status = o.status ?? 'succeeded';
  const done = status === 'succeeded';
  for (const [asset, kind] of [[`${id}-video`, 'video/mp4'], [`${id}-poster`, 'image/jpeg']]) {
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, $2, 'output', $3, $1, $4, 10, 'ws_vet')`, [asset, userId, `assets/${asset}`, kind]);
  }
  await pool.query(
    `insert into jobs (id, user_id, team_id, store_id, model, provider, preset_id, prompt, aspect, duration_s, input_asset_ids, status, output_asset_id, poster_asset_id, created_at, workspace_id)
     values ($1, $2, 'team-unassigned', $3, $4, 'fal', 'gentle-push-in', 'a prompt', $5, 8, $6, $7, $8, $9, coalesce($10::timestamptz, now()), 'ws_vet')`,
    [id, userId, o.storeId ?? null, o.model ?? 'fal-test', o.aspect ?? '9:16', o.inputs ?? [], status, done ? `${id}-video` : null, done ? `${id}-poster` : null, o.createdAt ?? null],
  );
  const book = (kind: string, usd: string, isFinal: boolean) =>
    pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, is_final, workspace_id)
       select $2, $3, to_char(created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM'), (created_at at time zone 'Asia/Ho_Chi_Minh')::date, user_id, team_id, id, $4, workspace_id from jobs where id = $1`,
      [id, kind, usd, isFinal],
    );
  await book('estimate', '1.6000', false);
  if (o.final !== false && done) await book('actual_adjustment', '0.0000', true);
  return id;
}

async function input(id: string, ownerId: string) {
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, $2, 'input', $3, 'in.png', 'image/png', 1, 'ws_vet')`, [id, ownerId, `assets/${id}`]);
}

const audits = async (target: string) => (await pool.query('select actor_id, action, old_value, new_value from audit_entries where target = $1 order by id', [target])).rows;
const libraryIds = async (cookie: string, query = '') => ((await (await GET_LIBRARY(req(`/api/library${query}`, cookie))).json()) as { clips: { id: string }[] }).clips.map((c) => c.id);

let alice: Awaited<ReturnType<typeof newUser>>;
let bob: Awaited<ReturnType<typeof newUser>>;
let admin: Awaited<ReturnType<typeof newUser>>;

beforeAll(async () => {
  await ensureBucket();
  await pool.query(`insert into stores (id, name, code, hidden, workspace_id) values ('store-ok', 'Store', 'S1', false, 'ws_vet'), ('store-hidden', 'Hidden', 'S2', true, 'ws_vet')`);
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled, pass_seed_passes, pass_seed_total) values
       ('fal-test', 'fal', 'x', 'Fal test', '{9:16,1:1}', '{5,8,10}', 2, '720p', 0.2, '{}', true, 8, 10),
       ('cheap-test', 'fal', 'x', 'Cheap test', '{9:16}', '{5,8}', 2, '720p', 0.1, '{}', true, 8, 10),
       ('mock-sample', 'mock', 'mock', 'Mock', '{9:16}', '{5,8}', 4, '720p', 0.1, '{}', true, 5, 10)`,
  );
  await pool.query(`update model_configs set enabled = false where id = 'kling-o3-pro'`); // migration 0013 enables it; this file lists only its own models
  await pool.query(`update model_configs set enabled = false where id in ('veo-3.1', 'veo-3.1-vertex')`); // migration 0075 enables them; this file lists only its own models
  alice = await newUser('alice@example.test', 'Nguyễn Văn Đạt');
  bob = await newUser('bob@example.test', 'Bob');
  admin = await newUser('admin@example.test', 'Admin', 'admin');
});

afterAll(async () => {
  try {
    const Bucket = bucketName();
    const { Contents = [] } = await s3().send(new ListObjectsV2Command({ Bucket }));
    if (Contents.length > 0) await s3().send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: Contents.flatMap(({ Key }) => (Key ? [{ Key }] : [])) } }));
    await s3().send(new DeleteBucketCommand({ Bucket }));
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

describe('GET /api/jobs?mine', () => {
  test('lists only the caller own jobs, newest first, without deleted ones, and asks for ?mine', async () => {
    const mineOld = await clip(alice.id, { createdAt: '2026-01-01T00:00:00Z' });
    const mineNew = await clip(alice.id, { status: 'queued' });
    const deleted = await clip(alice.id);
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [deleted]);
    const theirs = await clip(bob.id);

    expect((await GET_MINE(req('/api/jobs?mine'))).status).toBe(401);
    expect((await GET_MINE(req('/api/jobs', alice.cookie))).status).toBe(400);
    const body = (await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { jobs: { id: string; status: string; ratio: string; durationSec: number; retried: boolean }[] };
    const ids = body.jobs.map((j) => j.id);
    expect(ids).toEqual([mineNew, mineOld]);
    expect(ids).not.toContain(theirs);
    expect(body.jobs[0]).toMatchObject({ status: 'queued', ratio: '9:16', durationSec: 8, retried: false });
  });

  test("gives the History card the member's own words, the inputs, the format and the caller's favourite", async () => {
    // A disabled model of its own, so these clips move no other model's score.
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('history-test', 'fal', 'x', 'History test', '{9:16}', '{8}', 2, '720p', 0.2, '{}', false)`);
    const preset = await clip(alice.id, { inputs: ['in-1', 'in-2'], model: 'history-test' });
    const free = await clip(alice.id, { model: 'history-test' });
    await pool.query(`update jobs set preset_id = null, prompt = 'my own words' where id = $1`, [free]);
    const marketing = await clip(alice.id, { model: 'history-test' });
    await pool.query(`update jobs set feature = 'marketing', prompt = 'a composed prompt', params = '{"format": "advanced", "brief": "my brief"}' where id = $1`, [marketing]);
    await pool.query('insert into favorites (user_id, job_id) values ($1, $2), ($3, $4)', [alice.id, free, bob.id, preset]);
    const { jobs } = (await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { jobs: { id: string }[] };
    const byId = (id: string) => jobs.find((j) => j.id === id);
    expect(byId(preset)).toMatchObject({ text: null, inputAssetIds: ['in-1', 'in-2'], format: null, favorite: false }); // a preset's prompt is not the member's, and Bob's favourite is his
    expect(byId(free)).toMatchObject({ text: 'my own words', favorite: true });
    expect(byId(marketing)).toMatchObject({ text: 'my brief', format: 'advanced', roles: null }); // never the composed prompt
    // An Unboxing job names its photos, so the tray puts each one in its slot.
    await pool.query(`update jobs set params = '{"format": "unboxing", "roles": "product,packaging"}' where id = $1`, [marketing]);
    const again = (await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { jobs: { id: string }[] };
    expect(again.jobs.find((j) => j.id === marketing)).toMatchObject({ format: 'unboxing', roles: 'product,packaging' });
    // Leave the shared fixtures as found: later tests count Alice's favourites and every clip.
    await pool.query('delete from favorites where job_id = any($1)', [[preset, free]]);
    await pool.query('update jobs set deleted_at = now() where id = any($1)', [[preset, free, marketing]]);
  });

  test('names the reason when the provider refused the input image, and leaves it null for any other failure', async () => {
    // A disabled model of its own, so these failures move no other model's score.
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('refusal-test', 'fal', 'x', 'Refusal test', '{9:16}', '{8}', 2, '720p', 0.2, '{}', false)`);
    const refused = await clip(alice.id, { status: 'failed', model: 'refusal-test' });
    await pool.query(`update jobs set error = $2 where id = $1`, [refused, 'byteplus submit: HTTP 400 {"error":{"code":"InputImageSensitiveContentDetected.PrivacyInformation","message":"may contain real person"}}']);
    const other = await clip(alice.id, { status: 'failed', model: 'refusal-test' });
    await pool.query(`update jobs set error = 'submit failed: socket hang up' where id = $1`, [other]);
    const { jobs } = (await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { jobs: { id: string; failureReason: string | null }[] };
    const reason = (id: string) => jobs.find((j) => j.id === id)?.failureReason;
    expect([reason(refused), reason(other)]).toEqual(['real_person', null]);
    await pool.query('update jobs set deleted_at = now() where id = any($1)', [[refused, other]]);
  });

  test("counts the whole app's queued and running jobs, other members' too", async () => {
    const queue = async () => ((await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { queue: { queued: number; running: number } }).queue;
    const before = await queue();
    const ids = [await clip(bob.id, { status: 'queued' }), await clip(bob.id, { status: 'running' }), await clip(alice.id, { status: 'queued' })];
    expect(await queue()).toEqual({ queued: before.queued + 2, running: before.running + 1 });
    await pool.query('update jobs set deleted_at = now() where id = any($1)', [ids]);
  });

  test('reports the worker offline until a heartbeat is under 60 s old', async () => {
    const offline = async () => ((await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { workerOffline: boolean }).workerOffline;
    expect(await offline()).toBe(true);
    await pool.query(`insert into worker_heartbeat (worker_id) values ('w1')`);
    expect(await offline()).toBe(false);
    await pool.query(`update worker_heartbeat set beat_at = now() - interval '61 seconds'`);
    expect(await offline()).toBe(true);
  });
});

describe('GET /api/library', () => {
  test('lists every user live clip with creator, model, ratio, duration, cost, MOCK flag and verdict, and leaves out jobs that are not clips', async () => {
    const a = await clip(alice.id, { id: 'lib-a', createdAt: '2026-10-22T17:30:00Z', aspect: '1:1' });
    const b = await clip(bob.id, { id: 'lib-b', createdAt: '2026-10-21T05:00:00Z', final: false });
    const failed = await clip(alice.id, { status: 'failed' });
    const deleted = await clip(bob.id);
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [deleted]);
    await pool.query(`update jobs set is_mock = true where id = $1`, [b]);
    await pool.query(`insert into verdicts (id, job_id, output_asset_id, verdict, fault, marked_by) values ('v1', 'lib-a', 'lib-a-video', 'fail', 'flicker', $1)`, [alice.id]);

    expect((await GET_LIBRARY(req('/api/library'))).status).toBe(401);
    const res = await GET_LIBRARY(req('/api/library', bob.cookie));
    const body = (await res.json()) as { clips: Record<string, unknown>[]; creators: { id: string; name: string }[]; hasMore: boolean };
    const ids = body.clips.map((c) => c.id);
    expect(ids).toContain(a);
    expect(ids).toContain(b);
    expect(ids).not.toContain(failed);
    expect(ids).not.toContain(deleted);
    expect(ids.indexOf(a)).toBeLessThan(ids.indexOf(b)); // newest first
    expect(body.clips.find((c) => c.id === a)).toEqual({
      id: a, creator: { id: alice.id, name: 'Nguyễn Văn Đạt', system: false }, createdAt: '2026-10-22T17:30:00.000Z', modelId: 'fal-test', modelLabel: 'Fal test', ratio: '1:1', durationSec: 8, lengthSec: null,
      feature: 'video', mediaType: 'video', resolution: null, isMock: false, videoAssetId: 'lib-a-video', posterAssetId: 'lib-a-poster', storeId: null, storeName: null, costUsd: '1.6000', costFinal: true, qc: null, verdict: { verdict: 'fail', fault: 'flicker', featured: false, markedBy: alice.id },
      favorite: false, boardIds: [], example: false, productType: null, prompt: null, canEdit: false, mine: false, downloadName: expect.stringMatching(/^20261023-nguyen-van-dat-lib-a\.mp4$/),
    });
    expect(body.clips.find((c) => c.id === b)).toMatchObject({ isMock: true, costFinal: false, verdict: null, canEdit: true }); // bob is the creator
    expect(body.creators).toEqual(expect.arrayContaining([{ id: alice.id, name: 'Nguyễn Văn Đạt' }, { id: bob.id, name: 'Bob' }]));
    expect(body.hasMore).toBe(false);
    expect(body).toMatchObject({ isAdmin: false }); // the store control of the Library cards is for Admins
    expect(await (await GET_LIBRARY(req('/api/library', admin.cookie))).json()).toMatchObject({ isAdmin: true });
  });

  test("lengthSec is the output clip's own length to 0.1 s once recorded (null before), while durationSec stays the length asked", async () => {
    const known = await clip(alice.id, { id: 'dur-known' });
    const unknown = await clip(alice.id, { id: 'dur-unknown' });
    await pool.query(`update assets set duration_ms = 3749 where id = 'dur-known-video'`); // a job that asked for 8 s whose clip plays 3.7 s
    await pool.query(`update jobs set is_mock = true where id = any($1)`, [[known, unknown]]); // keeps them out of the model scores of the later tests
    const body = (await (await GET_LIBRARY(req('/api/library', alice.cookie))).json()) as { clips: { id: string; durationSec: number; lengthSec: number | null }[] };
    expect(body.clips.filter((c) => [known, unknown].includes(c.id)).map((c) => [c.id, c.lengthSec, c.durationSec]).sort()).toEqual([['dur-known', 3.7, 8], ['dur-unknown', null, 8]]);
    await pool.query(`update jobs set deleted_at = now() where id = any($1)`, [[known, unknown]]); // the later tests count the live clips
  });

  test('filters by creator, by ICT date and by ratio', async () => {
    const lib = async (query: string) => (await libraryIds(bob.cookie, query)).filter((id) => id.startsWith('lib-'));
    expect(await lib(`?creator=${alice.id}`)).toEqual(['lib-a']);
    expect(await lib(`?creator=${bob.id}`)).toEqual(['lib-b']);
    // lib-a ran at 00:30 on 23 October in Ho Chi Minh time, which is still 22 October in UTC.
    expect(await lib('?date=2026-10-23')).toEqual(['lib-a']);
    expect(await lib('?date=2026-10-22')).toEqual([]);
    expect(await lib('?date=2026-10-21')).toEqual(['lib-b']);
    expect(await lib('?ratio=1:1')).toEqual(['lib-a']);
    expect(await lib('?ratio=9:16')).toEqual(['lib-b']);
    expect(await lib(`?creator=${bob.id}&ratio=1:1`)).toEqual([]);
    // The last days count from today in Ho Chi Minh time; both ran in October 2026, so a week ago or more by now (e2e covers today's items).
    expect(await lib('?days=7')).toEqual([]);
    expect(await lib('?days=1')).toEqual([]);
    // Whole days back from now keep the same Vietnam clock time, so a week ago is the first day left out.
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    await clip(alice.id, { id: 'lib-now', createdAt: ago(0) });
    await clip(alice.id, { id: 'lib-6d', createdAt: ago(6) });
    await clip(alice.id, { id: 'lib-7d', createdAt: ago(7) });
    expect(await lib('?days=1')).toEqual(['lib-now']);
    expect(await lib('?days=7')).toEqual(['lib-now', 'lib-6d']);
    expect((await lib('?days=30')).slice(0, 3)).toEqual(['lib-now', 'lib-6d', 'lib-7d']);
    // Out of the later lists and scores: deleted, on a disabled model (costs are append-only, so the rows stay).
    await pool.query(`update jobs set deleted_at = now(), model = 'kling-o3-pro' where id = any($1)`, [['lib-now', 'lib-6d', 'lib-7d']]);
  });

  test('filters by verdict: unmarked, any Pass, featured only, or Fail', async () => {
    // A switched-off model of their own, so these marks leave the model scores the later tests check alone.
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('vf-model', 'fal', 'x', 'Verdict filter', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
    const [plain, pass, star, fail] = await Promise.all(['vf-plain', 'vf-pass', 'vf-star', 'vf-fail'].map((id) => clip(alice.id, { id, model: 'vf-model' })));
    await pool.query(
      `insert into verdicts (id, job_id, output_asset_id, verdict, fault, featured, marked_by) values
         ('vf1', $1, $1 || '-video', 'pass', null, false, $4), ('vf2', $2, $2 || '-video', 'pass', null, true, $4), ('vf3', $3, $3 || '-video', 'fail', 'flicker', false, $4)`,
      [pass, star, fail, alice.id],
    );
    const lib = async (query: string) => (await libraryIds(bob.cookie, query)).filter((id) => id.startsWith('vf-')).sort();
    expect(await lib('')).toEqual([fail, pass, plain, star].sort());
    expect(await lib('?verdict=none')).toEqual([plain]);
    expect(await lib('?verdict=pass')).toEqual([pass, star].sort());
    expect(await lib('?verdict=featured')).toEqual([star]);
    expect(await lib('?verdict=fail')).toEqual([fail]);
    expect(await lib(`?verdict=none&creator=${bob.id}`)).toEqual([]);
  });

  test('counts the unmarked items the caller may mark: their own, or every one for an Admin', async () => {
    const unmarked = async (cookie: string) => ((await (await GET_LIBRARY(req('/api/library', cookie))).json()) as { unmarked: number }).unmarked;
    const before = { alice: await unmarked(alice.cookie), bob: await unmarked(bob.cookie), admin: await unmarked(admin.cookie) };
    // A switched-off model of their own, so these clips leave the model scores the later tests check alone.
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('um-model', 'fal', 'x', 'Unmarked count', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
    await clip(alice.id, { id: 'um-a1', model: 'um-model' });
    const marked = await clip(alice.id, { id: 'um-a2', model: 'um-model' });
    await pool.query(`insert into verdicts (id, job_id, output_asset_id, verdict, fault, featured, marked_by) values ('um1', $1, $1 || '-video', 'pass', null, false, $2)`, [marked, alice.id]);
    expect(await unmarked(alice.cookie)).toBe(before.alice + 1); // her new unmarked clip; the marked one does not count
    expect(await unmarked(bob.cookie)).toBe(before.bob); // he may not mark hers
    expect(await unmarked(admin.cookie)).toBe(before.admin + 1);
  });

  test.each(['?date=2026-13-45', '?date=yesterday', '?days=2', '?days=', '?offset=-1', '?offset=x', '?favorites=0', '?sort=random', '?verdict=good', '?verdict=', '?verdict=toString'])('answers 400 for %s', async (query) => {
    expect((await GET_LIBRARY(req(`/api/library${query}`, bob.cookie))).status).toBe(400);
  });

  test('sorts oldest first on request', async () => {
    const lib = async (query: string) => (await libraryIds(bob.cookie, query)).filter((id) => id.startsWith('lib-'));
    expect(await lib('')).toEqual(['lib-a', 'lib-b']);
    expect(await lib('?sort=oldest')).toEqual(['lib-b', 'lib-a']);
    expect(await lib('?sort=newest')).toEqual(['lib-a', 'lib-b']);
  });

  test('keeps favourites per user: each sees and filters only their own, and taking one out is harmless twice', async () => {
    const fav = (id: string, cookie: string | undefined, favorite: unknown) => PUT_FAVORITE(req(`/api/jobs/${id}/favorite`, cookie, { method: 'PUT', body: JSON.stringify({ favorite }) }), ctx(id));
    expect((await fav('lib-a', undefined, true)).status).toBe(401);
    expect((await fav('lib-a', bob.cookie, 'yes')).status).toBe(400);
    expect((await fav('no-such-clip', bob.cookie, true)).status).toBe(404);
    expect(await (await fav('lib-a', bob.cookie, true)).json()).toEqual({ favorite: true });
    expect((await fav('lib-a', bob.cookie, true)).status).toBe(200); // again: still one row
    expect((await pool.query(`select count(*)::int as n from favorites where job_id = 'lib-a'`)).rows[0].n).toBe(1);

    const lib = async (cookie: string, query: string) => ((await (await GET_LIBRARY(req(`/api/library${query}`, cookie))).json()) as { clips: { id: string; favorite: boolean }[] }).clips;
    expect((await lib(bob.cookie, '?favorites=1')).map((c) => c.id)).toEqual(['lib-a']);
    expect((await lib(bob.cookie, '')).find((c) => c.id === 'lib-a')?.favorite).toBe(true);
    expect((await lib(alice.cookie, '')).find((c) => c.id === 'lib-a')?.favorite).toBe(false); // another user's favourite is private
    expect(await lib(alice.cookie, '?favorites=1')).toEqual([]);

    expect(await (await fav('lib-a', bob.cookie, false)).json()).toEqual({ favorite: false });
    expect((await fav('lib-a', bob.cookie, false)).status).toBe(200);
    expect(await lib(bob.cookie, '?favorites=1')).toEqual([]);
  });

  test('searches the model name and the creator own prompt, case-insensitive and with LIKE wildcards taken literally', async () => {
    // Switched-off models of their own, so the model scores the later tests check stay the same.
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values
         ('find-a', 'fal', 'x', 'Alpha search', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false), ('find-b', 'fal', 'x', 'Beta', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
    const free = await clip(alice.id, { id: 'find-free', model: 'find-b' });
    await pool.query(`update jobs set preset_id = null, prompt = 'Áo khoác DENIM 100% cotton' where id = $1`, [free]);
    const snake = await clip(alice.id, { id: 'find-snake', model: 'find-a' });
    await pool.query(`update jobs set feature = 'image', preset_id = null, prompt = 'serum_bottle on marble' where id = $1`, [snake]);
    const composed = await clip(alice.id, { id: 'find-composed', model: 'find-a' }); // a preset's prompt is not the creator's words
    await pool.query(`update jobs set prompt = 'denim jacket preset' where id = $1`, [composed]);
    const found = async (q: string) => (await libraryIds(bob.cookie, `?q=${encodeURIComponent(q)}`)).filter((id) => id.startsWith('find-')).sort();
    expect(await found('denim')).toEqual([free]);
    expect(await found('  Áo khoác  ')).toEqual([free]);
    expect(await found('%')).toEqual([free]);
    expect(await found('_')).toEqual([snake]);
    expect(await found('alpha SEARCH')).toEqual([composed, snake].sort());
    expect(await found('   ')).toEqual([composed, free, snake].sort()); // blank is no search
    const items = ((await (await GET_LIBRARY(req('/api/library?q=find', bob.cookie))).json()) as { clips: unknown[] }).clips;
    expect(items).toEqual([]); // ids are not searched
    const all = ((await (await GET_LIBRARY(req('/api/library', bob.cookie))).json()) as { clips: { id: string; prompt: string | null }[] }).clips;
    expect(Object.fromEntries(all.filter((c) => c.id.startsWith('find-')).map((c) => [c.id, c.prompt]))).toEqual({ [free]: 'Áo khoác DENIM 100% cotton', [snake]: 'serum_bottle on marble', [composed]: null });
    expect((await GET_LIBRARY(req(`/api/library?q=${'x'.repeat(201)}`, bob.cookie))).status).toBe(400);
    expect((await GET_LIBRARY(req(`/api/library?q=${'x'.repeat(200)}`, bob.cookie))).status).toBe(200);
  });

  test('since lists only results finished after it, a result with no finish time by when it was made', async () => {
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('since-model', 'fal', 'x', 'Since', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`);
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const old = await clip(alice.id, { id: 'since-old', model: 'since-model', createdAt: new Date(Date.now() - 7200_000).toISOString() });
    const late = await clip(alice.id, { id: 'since-late', model: 'since-model', createdAt: new Date(Date.now() - 7200_000).toISOString() });
    await pool.query(`update jobs set finished_at = created_at + interval '1 minute' where id = $1`, [old]);
    await pool.query(`update jobs set finished_at = now() where id = $1`, [late]);
    const fresh = await clip(alice.id, { id: 'since-fresh', model: 'since-model' }); // no finished_at
    const ids = (await libraryIds(bob.cookie, `?since=${encodeURIComponent(hourAgo)}`)).filter((id) => id.startsWith('since-'));
    expect(ids).toEqual([fresh, late]);
    expect((await GET_LIBRARY(req('/api/library?since=yesterday', bob.cookie))).status).toBe(400);
    expect((await GET_LIBRARY(req('/api/library?since=0000-01-01T00:00:00Z', bob.cookie))).status).toBe(400);
    expect((await GET_LIBRARY(req('/api/library?since=2026-02-30T00:00:00Z', bob.cookie))).status).toBe(200); // JS rolls it to 2 March
  });

  test('searches a brief and the store name, ignoring case and Vietnamese diacritics', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('diac-model', 'fal', 'x', 'Diacritics', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
    await pool.query(`insert into stores (id, name, code, workspace_id) values ('store-diac', 'Cửa hàng Đỏ Empower', 'S9', 'ws_vet')`);
    const brief = await clip(alice.id, { id: 'diac-brief', model: 'diac-model' });
    await pool.query(`update jobs set feature = 'marketing', preset_id = null, params = '{"brief":"Người mẫu mặc áo ĐỎ"}' where id = $1`, [brief]);
    const stored = await clip(alice.id, { id: 'diac-store', model: 'diac-model', storeId: 'store-diac' });
    const found = async (q: string) => (await libraryIds(bob.cookie, `?q=${encodeURIComponent(q)}`)).filter((id) => id.startsWith('diac-')).sort();
    expect(await found('nguoi mau')).toEqual([brief]);
    expect(await found('NGƯỜI MẪU')).toEqual([brief]);
    expect(await found('do')).toEqual([brief, stored].sort()); // đỏ in the brief, Đỏ in the store name
    expect(await found('đỏ')).toEqual([brief, stored].sort());
    expect(await found('empower')).toEqual([stored]);
    expect(await found('cua hang')).toEqual([stored]);
    expect(await found('khong co')).toEqual([]);
  });

  test('filters by store (an id, or none), names the store of each item, and keeps a closed store from members', async () => {
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('stf-model', 'fal', 'x', 'Store filter', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`);
    await pool.query(`insert into stores (id, name, code, workspace_id) values ('stf-a', 'Cửa hàng Lọc', 'SF1', 'ws_vet')`);
    const open = await clip(alice.id, { id: 'stf-open', model: 'stf-model', storeId: 'stf-a' });
    const closed = await clip(alice.id, { id: 'stf-closed', model: 'stf-model', storeId: 'store-hidden' });
    const none = await clip(alice.id, { id: 'stf-none', model: 'stf-model' });
    const lib = async (cookie: string, query: string) => (await libraryIds(cookie, query)).filter((id) => id.startsWith('stf-')).sort();
    expect(await lib(bob.cookie, '?store=stf-a')).toEqual([open]);
    expect(await lib(bob.cookie, '?store=none')).toEqual([none]);
    expect(await lib(bob.cookie, '?store=no-such-store')).toEqual([]); // a stale link: no error, nothing matches
    expect(await lib(bob.cookie, '?store=store-hidden')).toEqual([]);
    expect(await lib(bob.cookie, '?store=')).toEqual([closed, none, open].sort()); // blank is no filter
    expect(await lib(admin.cookie, '?store=store-hidden')).toEqual([closed]);
    const body = async (cookie: string) => (await (await GET_LIBRARY(req('/api/library', cookie))).json()) as { clips: { id: string; storeName: string | null }[]; stores: { id: string; name: string }[] };
    const member = await body(bob.cookie);
    expect(Object.fromEntries(member.clips.filter((c) => c.id.startsWith('stf-')).map((c) => [c.id, c.storeName]))).toEqual({ [open]: 'Cửa hàng Lọc', [closed]: null, [none]: null });
    expect(member.stores).toEqual(expect.arrayContaining([{ id: 'stf-a', name: 'Cửa hàng Lọc' }]));
    expect(member.stores.map((s) => s.id)).not.toContain('store-hidden'); // as in the store picker
    const boss = await body(admin.cookie);
    expect(boss.clips.find((c) => c.id === closed)?.storeName).toBe('Hidden');
    expect(boss.stores.map((s) => s.id)).toContain('store-hidden');
    expect(member.stores.map((s) => s.id)).not.toContain('store-ok'); // no live item: not offered
  });

  test('shows and filters the real shape of the output, and ignores a ratio it does not know', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('shape-model', 'fal', 'x', 'Shape', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
    // Saved as 9:16 but 768x768; saved as auto but 896x1200; saved as 9:16 with no size known.
    const square = await clip(alice.id, { id: 'shape-square', model: 'shape-model' });
    const auto = await clip(alice.id, { id: 'shape-auto', model: 'shape-model' });
    const unknown = await clip(alice.id, { id: 'shape-unknown', model: 'shape-model' });
    await pool.query(`update assets set width = 768, height = 768 where id = 'shape-square-video'`);
    await pool.query(`update assets set width = 896, height = 1200 where id = 'shape-auto-video'`);
    await pool.query(`update jobs set aspect = 'auto' where id = $1`, [auto]);
    const lib = async (query: string) => (await libraryIds(bob.cookie, query)).filter((id) => id.startsWith('shape-')).sort();
    expect(await lib('?ratio=1:1')).toEqual([square]);
    expect(await lib('?ratio=3:4')).toEqual([auto]);
    expect(await lib('?ratio=9:16')).toEqual([unknown]);
    expect(await lib('?ratio=auto')).toEqual([]);
    expect(await lib('?ratio=16:9')).toEqual([]); // a ratio the list has no output of
    const res = await GET_LIBRARY(req('/api/library?ratio=7:3', bob.cookie)); // a link the page can produce: no error, no filter
    expect(res.status).toBe(200);
    expect(await lib('?ratio=7:3')).toEqual([auto, square, unknown].sort());
    const body = (await (await GET_LIBRARY(req('/api/library', bob.cookie))).json()) as { clips: { id: string; ratio: string }[]; ratios: string[] };
    expect(Object.fromEntries(body.clips.filter((c) => c.id.startsWith('shape-')).map((c) => [c.id, c.ratio]))).toEqual({ [square]: '1:1', [auto]: '3:4', [unknown]: '9:16' });
    expect(body.ratios).toEqual(expect.arrayContaining(['9:16', '1:1', '3:4']));
    expect(body.ratios.indexOf('1:1')).toBeLessThan(body.ratios.indexOf('9:16')); // the order of IMAGE_RATIOS
  });

  test('pages by 24', async () => {
    const carol = await newUser('carol@example.test', 'Carol');
    for (let i = 0; i < 25; i++) await clip(carol.id);
    const page = async (offset: number) => (await (await GET_LIBRARY(req(`/api/library?creator=${carol.id}&offset=${offset}`, carol.cookie))).json()) as { clips: unknown[]; hasMore: boolean };
    expect(await page(0)).toMatchObject({ hasMore: true, clips: expect.any(Array) });
    expect((await page(0)).clips).toHaveLength(24);
    expect(await page(24)).toMatchObject({ hasMore: false, clips: [expect.anything()] });
  });

  test('id keeps only that item, whatever its place in the list; a failed or unknown job finds nothing and a bad id is refused', async () => {
    const dan = await newUser('dan@example.test', 'Dan');
    // A disabled model: its jobs stay out of the model scores GET /api/models checks below.
    const oldest = await clip(dan.id, { model: 'kling-o3-pro', createdAt: '2026-01-01T00:00:00Z' });
    await clip(dan.id, { model: 'kling-o3-pro' });
    const failed = await clip(dan.id, { model: 'kling-o3-pro', status: 'failed' });
    const ids = async (id: string) => ((await (await GET_LIBRARY(req(`/api/library?id=${encodeURIComponent(id)}`, dan.cookie))).json()) as { clips: { id: string }[] }).clips.map((c) => c.id);
    expect(await ids(oldest)).toEqual([oldest]);
    expect(await ids(failed)).toEqual([]);
    expect(await ids('no-such-job')).toEqual([]);
    expect((await GET_LIBRARY(req('/api/library?id=', dan.cookie))).status).toBe(400);
    expect((await GET_LIBRARY(req(`/api/library?id=${'x'.repeat(101)}`, dan.cookie))).status).toBe(400);
  });
});

describe('images in the Library', () => {
  let seqImage = 0;
  /** A succeeded image job of the user, with its output image (no poster) and a 0.15 USD ledger total. */
  async function imageClip(userId: string, o: { id?: string; feature?: string; resolution?: string; ratio?: string; filename?: string; createdAt?: string } = {}): Promise<string> {
    const id = o.id ?? `img-${++seqImage}-${randomBytes(4).toString('hex')}`;
    const [w, h] = (o.ratio ?? '1:1').split(':').map((n) => Number(n) * 16); // a picture of the ratio it was asked for
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, width, height, workspace_id) values ($1, $2, 'output', $3, $4, 'image/png', 10, $5, $6, 'ws_vet')`, [`${id}-out`, userId, `assets/${id}-out`, o.filename ?? `image-${id.slice(0, 8)}.png`, w, h]);
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, status, output_asset_id, created_at, workspace_id)
       values ($1, $2, 'team-unassigned', $3, 'nano-banana-pro', 'fal', 'a prompt', $4, 0, $5, '{}', 'succeeded', $6, coalesce($7::timestamptz, now()), 'ws_vet')`,
      [id, userId, o.feature ?? 'image', o.ratio ?? '1:1', JSON.stringify({ resolution: o.resolution ?? '2K' }), `${id}-out`, o.createdAt ?? null],
    );
    await pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, is_final, workspace_id)
       select 'estimate', 0.15, to_char(created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM'), (created_at at time zone 'Asia/Ho_Chi_Minh')::date, user_id, team_id, id, true, workspace_id from jobs where id = $1`,
      [id],
    );
    return id;
  }
  const items = async (cookie: string, query = '') => ((await (await GET_LIBRARY(req(`/api/library${query}`, cookie))).json()) as { clips: Record<string, unknown>[] }).clips;

  test('lists an image with its feature, media type, resolution, no poster and a download name that ends in its type', async () => {
    const id = await imageClip(alice.id, { id: 'img-list-a', createdAt: '2026-10-22T17:30:00Z', ratio: '3:4' });
    const day = await items(bob.cookie, '?date=2026-10-23');
    const item = day.find((c) => c.id === id);
    expect(item).toMatchObject({
      feature: 'image', mediaType: 'image', resolution: '2K', ratio: '3:4', durationSec: 0, videoAssetId: `${id}-out`, posterAssetId: null, costUsd: '0.1500',
      downloadName: '20261023-nguyen-van-dat-img-list.png', canEdit: false, mine: false,
    });
    expect(day.find((c) => c.id === 'lib-a')).toMatchObject({ feature: 'video', mediaType: 'video', resolution: null });
  });

  test('filters by kind: images, videos, one feature, the four Marketing Studio formats, and every app feature', async () => {
    const v = await clip(alice.id, { id: 'kind-video' });
    const mk = await clip(alice.id, { id: 'kind-marketing' });
    await pool.query(`update jobs set feature = 'marketing' where id = $1`, [mk]);
    const ma = await clip(alice.id, { id: 'kind-marketing-advanced' });
    await pool.query(`update jobs set feature = 'marketing', params = '{"format":"advanced","audio":"on"}' where id = $1`, [ma]);
    const mu = await clip(alice.id, { id: 'kind-marketing-unboxing', model: 'kling-o3-pro' }); // a model the later score tests do not rank
    await pool.query(`update jobs set feature = 'marketing', params = '{"format":"unboxing","audio":"on","roles":"product"}' where id = $1`, [mu]);
    const mr = await clip(alice.id, { id: 'kind-marketing-review', model: 'kling-o3-pro' });
    await pool.query(`update jobs set feature = 'marketing', params = '{"format":"review","audio":"on","highlights":"a"}' where id = $1`, [mr]);
    const im = await imageClip(alice.id, { id: 'kind-image', feature: 'image' });
    const to = await imageClip(alice.id, { id: 'kind-tryon', feature: 'try_on' });
    const rf = await imageClip(alice.id, { id: 'kind-reframe', feature: 'reframe' });
    const mc = await imageClip(alice.id, { id: 'kind-motion', feature: 'motion_control' });
    await pool.query(`update assets set mime = 'video/mp4' where id = $1`, [`${mc}-out`]); // an app that outputs a video
    const kind = async (k: string) => (await items(bob.cookie, `?kind=${k}`)).map((c) => c.id as string).filter((id) => id.startsWith('kind-')).sort();
    expect(await kind('all')).toEqual([im, mk, ma, mu, mr, mc, rf, to, v].sort());
    expect(await kind('images')).toEqual([im, rf, to].sort());
    expect(await kind('videos')).toEqual([mc, mk, ma, mu, mr, v].sort());
    expect(await kind('try_on')).toEqual([to]);
    expect(await kind('image')).toEqual([im]);
    expect(await kind('video')).toEqual([v]);
    expect(await kind('marketing')).toEqual([mk, ma, mu, mr].sort());
    expect(await kind('marketing_ugc')).toEqual([mk]);
    expect(await kind('marketing_advanced')).toEqual([ma]);
    expect(await kind('marketing_unboxing')).toEqual([mu]);
    expect(await kind('marketing_review')).toEqual([mr]);
    expect(await kind('apps')).toEqual([mc, rf].sort());
    expect(await kind('reframe')).toEqual([rf]); // one app: just its feature
    expect(await kind('motion_control')).toEqual([mc]);
    expect(await kind('face_swap')).toEqual([]);
    for (const a of JOB_APPS) expect((await GET_LIBRARY(req(`/api/library?kind=${a.feature}`, bob.cookie))).status).toBe(200); // every app the picker offers is a kind
    expect((await GET_LIBRARY(req('/api/library?kind=smart-remake', bob.cookie))).status).toBe(400); // an app with no job of its own is not
    expect((await items(bob.cookie)).map((c) => c.id)).toEqual(expect.arrayContaining([v, im])); // no kind is all
    expect((await GET_LIBRARY(req('/api/library?kind=cats', bob.cookie))).status).toBe(400);
    expect((await GET_LIBRARY(req('/api/library?kind=toString', bob.cookie))).status).toBe(400);
  });

  test('combines kind with the creator filter', async () => {
    const mine = await imageClip(bob.id, { id: 'combo-bob' });
    await imageClip(alice.id, { id: 'combo-alice' });
    expect((await items(bob.cookie, `?kind=images&creator=${bob.id}`)).map((c) => c.id)).toEqual([mine]);
  });

  test('lets the creator mark and delete an image, and streams it with its own type', async () => {
    const id = await imageClip(alice.id, { id: 'img-own-a' });
    await putObject(`assets/${id}-out`, new Uint8Array(10), 'image/png');
    expect((await PUT_VERDICT(req(`/api/jobs/${id}/verdict`, alice.cookie, { method: 'PUT', body: JSON.stringify({ verdict: 'pass' }) }), ctx(id))).status).toBe(200);
    const content = await GET_CONTENT(req(`/api/assets/${id}-out/content`, bob.cookie), ctx(`${id}-out`));
    expect([content.status, content.headers.get('content-type')]).toEqual([200, 'image/png']);
    await content.arrayBuffer();
    const details = await GET_ASSET(req(`/api/assets/${id}-out`, bob.cookie), ctx(`${id}-out`));
    const download = await GET_DOWNLOAD(req(((await details.json()) as { downloadUrl: string }).downloadUrl, bob.cookie), ctx(`${id}-out`));
    expect(download.headers.get('content-disposition')).toContain(`attachment; filename="${(await pool.query(`select to_char(created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYYMMDD') as d from jobs where id = $1`, [id])).rows[0].d}-nguyen-van-dat-img-own-.png"`);
    await download.arrayBuffer();
    expect((await DELETE_JOB(req(`/api/jobs/${id}`, alice.cookie, { method: 'DELETE' }), ctx(id))).status).toBe(200);
    expect((await items(bob.cookie, '?kind=images')).map((c) => c.id)).not.toContain(id);
  });

  test('shows an image job in the tray and in the job detail with its resolution', async () => {
    const video = await clip(alice.id, { id: 'tray-video' });
    const id = await imageClip(alice.id, { id: 'img-tray-a', resolution: '4K' });
    const tray = (await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { jobs: Record<string, unknown>[] };
    expect(tray.jobs.find((j) => j.id === id)).toMatchObject({ feature: 'image', durationSec: 0, resolution: '4K' });
    expect(tray.jobs.find((j) => j.id === video)).toMatchObject({ feature: 'video', resolution: null });
    expect(await (await GET_JOB(req(`/api/jobs/${id}`, alice.cookie), ctx(id))).json()).toMatchObject({ feature: 'image', resolution: '4K', durationSec: 0 });
  });
  test("returns a Marketing job's own inputs for reuse and the Library recipe: hook, location, format, the brief and the script to anyone who may see it", async () => {
    const id = await clip(alice.id, { id: 'mkt-reuse' });
    await pool.query(`update jobs set feature = 'marketing', params = $2 where id = $1`, [id, { format: 'advanced', audio: 'on', hook: 'product-catch', location: 'bedroom', brief: 'my brief', script: 'my lines' }]);
    const as = async (cookie: string) => (await (await GET_JOB(req(`/api/jobs/${id}`, cookie), ctx(id))).json()) as Record<string, unknown>;
    expect(await as(alice.cookie)).toMatchObject({ format: 'advanced', hook: 'product-catch', location: 'bedroom', brief: 'my brief', script: 'my lines' });
    for (const cookie of [bob.cookie, admin.cookie]) expect(await as(cookie)).toMatchObject({ format: 'advanced', hook: 'product-catch', location: 'bedroom', brief: 'my brief', script: 'my lines' });
  });
  test("returns an Unboxing job's photo roles and a Review job's highlight lines as a list", async () => {
    const id = await clip(alice.id, { id: 'mkt-formats', model: 'kling-o3-pro' });
    const as = async () => (await (await GET_JOB(req(`/api/jobs/${id}`, bob.cookie), ctx(id))).json()) as Record<string, unknown>;
    await pool.query(`update jobs set feature = 'marketing', params = $2 where id = $1`, [id, { format: 'unboxing', audio: 'on', roles: 'model,product,packaging' }]);
    expect(await as()).toMatchObject({ format: 'unboxing', roles: 'model,product,packaging', highlights: null });
    await pool.query(`update jobs set params = $2 where id = $1`, [id, { format: 'review', audio: 'on', highlights: 'Vải mềm\nVừa vặn' }]);
    expect(await as()).toMatchObject({ format: 'review', roles: null, highlights: ['Vải mềm', 'Vừa vặn'] });
  });
});

describe('PUT /api/jobs/:id/verdict', () => {
  const mark = (cookie: string | undefined, id: string, body: unknown) => PUT_VERDICT(req(`/api/jobs/${id}/verdict`, cookie, { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
  const stored = async (id: string) => (await pool.query(`select v.verdict, v.fault, v.marked_by from verdicts v where v.job_id = $1`, [id])).rows[0];

  test('refuses a request without a session, an unknown clip, and a job that is not a Library clip', async () => {
    const id = await clip(alice.id);
    expect((await mark(undefined, id, { verdict: 'pass' })).status).toBe(401);
    expect((await mark(alice.cookie, 'nope', { verdict: 'pass' })).status).toBe(404);
    expect((await mark(alice.cookie, await clip(alice.id, { status: 'failed' }), { verdict: 'pass' })).status).toBe(404);
  });

  test('gives another Member 403 and changes nothing', async () => {
    const id = await clip(alice.id);
    expect((await mark(bob.cookie, id, { verdict: 'pass' })).status).toBe(403);
    expect(await stored(id)).toBeUndefined();
    expect(await audits(`job:${id}`)).toEqual([]);
  });

  test.each([
    ['a Fail without a fault', { verdict: 'fail' }],
    ['a Fail with an unknown fault', { verdict: 'fail', fault: 'ugly' }],
    ['an unknown verdict', { verdict: 'maybe' }],
    ['no body', null],
  ])('answers 400 for %s', async (_, body) => {
    const id = await clip(alice.id);
    expect((await mark(alice.cookie, id, body)).status).toBe(400);
    expect(await stored(id)).toBeUndefined();
  });

  test('lets the creator mark Pass and Fail with each of the faults and "other", and an Admin edit it, auditing every write', async () => {
    const id = await clip(alice.id);
    const res = await mark(alice.cookie, id, { verdict: 'pass', fault: 'flicker' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: { verdict: 'pass', fault: null, featured: false, markedBy: alice.id } });
    expect(await stored(id)).toEqual({ verdict: 'pass', fault: null, marked_by: alice.id });

    for (const fault of ['print_changed', 'off_colour', 'deformed', 'flicker', 'stray_text', 'other']) {
      expect((await mark(alice.cookie, id, { verdict: 'fail', fault })).status).toBe(200);
    }
    expect(await stored(id)).toEqual({ verdict: 'fail', fault: 'other', marked_by: alice.id });
    expect((await mark(admin.cookie, id, { verdict: 'pass' })).status).toBe(200);
    expect(await stored(id)).toEqual({ verdict: 'pass', fault: null, marked_by: admin.id });
    expect((await pool.query(`select count(*)::int as n from verdicts v where v.job_id = $1`, [id])).rows[0].n).toBe(1);

    const log = await audits(`job:${id}`);
    expect(log).toHaveLength(8);
    expect(log[0]).toEqual({ actor_id: alice.id, action: 'verdict.set', old_value: null, new_value: { verdict: 'pass', fault: null, featured: false, markedBy: alice.id } });
    expect(log[1]).toMatchObject({ old_value: { verdict: 'pass', fault: null, featured: false, markedBy: alice.id }, new_value: { verdict: 'fail', fault: 'print_changed', featured: false, markedBy: alice.id } });
    expect(log[7]).toEqual({
      actor_id: admin.id, action: 'verdict.set', old_value: { verdict: 'fail', fault: 'other', featured: false, markedBy: alice.id }, new_value: { verdict: 'pass', fault: null, featured: false, markedBy: admin.id },
    });
  });

  test('"Đạt · Nổi bật" is a featured Pass: it still counts as a Pass, is audited, shows in the Library, and a plain Pass or a Fail clears it', async () => {
    // A model of its own, off, so the model scores of the later tests do not move.
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('featured-test', 'fal', 'x', 'Featured test', '{9:16}', '{8}', 2, '720p', 0.2, '{}', false)`);
    const id = await clip(alice.id, { model: 'featured-test' });
    for (const body of [{ verdict: 'fail', fault: 'flicker', featured: true }, { verdict: 'pass', featured: 'yes' }]) expect((await mark(alice.cookie, id, body)).status, JSON.stringify(body)).toBe(400);
    expect(await stored(id)).toBeUndefined();
    const res = await mark(alice.cookie, id, { verdict: 'pass', featured: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: { verdict: 'pass', fault: null, featured: true, markedBy: alice.id } });
    expect((await pool.query(`select verdict, featured from verdicts where job_id = $1`, [id])).rows[0]).toEqual({ verdict: 'pass', featured: true });
    expect((await audits(`job:${id}`))[0].new_value).toEqual({ verdict: 'pass', fault: null, featured: true, markedBy: alice.id });
    const listed = ((await (await GET_LIBRARY(req('/api/library', alice.cookie))).json()) as { clips: { id: string; verdict: unknown }[] }).clips.find((c) => c.id === id);
    expect(listed?.verdict).toEqual({ verdict: 'pass', fault: null, featured: true, markedBy: alice.id });
    expect((await mark(alice.cookie, id, { verdict: 'pass' })).status).toBe(200);
    expect((await pool.query(`select featured from verdicts where job_id = $1`, [id])).rows[0].featured).toBe(false);
    await mark(alice.cookie, id, { verdict: 'pass', featured: true });
    expect((await mark(alice.cookie, id, { verdict: 'fail', fault: 'flicker' })).status).toBe(200);
    expect((await pool.query(`select verdict, featured from verdicts where job_id = $1`, [id])).rows[0]).toEqual({ verdict: 'fail', featured: false });
    await expect(pool.query(`update verdicts set featured = true where job_id = $1`, [id])).rejects.toThrow(/verdicts_featured_check/); // the database refuses a featured Fail too
  });
});

describe('/api/jobs/:id/example', () => {
  const call = (handler: typeof PUT_EXAMPLE, method: string, cookie: string | undefined, id: string) => handler(req(`/api/jobs/${id}/example`, cookie, { method }), ctx(id));
  // A model of its own, off, so the model scores of the later tests do not move.
  beforeAll(() => pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('example-test', 'fal', 'x', 'Example test', '{9:16}', '{8}', 2, '720p', 0.2, '{}', false)`));
  const tryOn = async (userId: string, inputs: string[] = []) => {
    const id = await clip(userId, { inputs, model: 'example-test' });
    await pool.query(`update jobs set feature = 'try_on', preset_id = null where id = $1`, [id]);
    return id;
  };

  test('only an Admin may check, add or remove one; a member, even the creator, gets 403 and nothing changes', async () => {
    const id = await tryOn(alice.id);
    expect((await call(GET_EXAMPLE, 'GET', undefined, id)).status).toBe(401);
    for (const [handler, method] of [[GET_EXAMPLE, 'GET'], [PUT_EXAMPLE, 'PUT'], [DELETE_EXAMPLE, 'DELETE']] as const) expect((await call(handler, method, alice.cookie, id)).status, method).toBe(403);
    expect((await call(PUT_EXAMPLE, 'PUT', admin.cookie, 'nope')).status).toBe(404);
    expect((await pool.query('select count(*)::int as n from examples where job_id = $1', [id])).rows[0].n).toBe(0);
  });

  test('a featured mark alone keeps a result off the Examples tab; an Admin puts it there and takes it off, each change audited once', async () => {
    const id = await tryOn(alice.id);
    expect((await PUT_VERDICT(req(`/api/jobs/${id}/verdict`, alice.cookie, { method: 'PUT', body: JSON.stringify({ verdict: 'pass', featured: true }) }), ctx(id))).status).toBe(200);
    expect(await libraryIds(bob.cookie, '?kind=try_on&example=1')).not.toContain(id);

    for (let i = 0; i < 2; i++) expect(await (await call(PUT_EXAMPLE, 'PUT', admin.cookie, id)).json()).toEqual({ example: true });
    expect(await libraryIds(bob.cookie, '?kind=try_on&example=1')).toContain(id);
    const listed = ((await (await GET_LIBRARY(req('/api/library?kind=try_on', bob.cookie))).json()) as { clips: { id: string; example: boolean }[] }).clips.find((c) => c.id === id);
    expect(listed?.example).toBe(true);

    expect(await (await call(DELETE_EXAMPLE, 'DELETE', admin.cookie, id)).json()).toEqual({ example: false });
    expect(await libraryIds(bob.cookie, '?kind=try_on&example=1')).not.toContain(id);
    expect((await audits(`job:${id}`)).filter((a) => a.action.startsWith('example.'))).toEqual([
      { actor_id: admin.id, action: 'example.add', old_value: { example: false }, new_value: { example: true } },
      { actor_id: admin.id, action: 'example.remove', old_value: { example: true }, new_value: { example: false } },
    ]);
    expect((await GET_LIBRARY(req('/api/library?example=yes', bob.cookie))).status).toBe(400);
  });

  test('refuses a result of a page without such a tab, and takes a Create video', async () => {
    const id = await clip(alice.id, { model: 'example-test' });
    await pool.query(`update jobs set feature = 'background_changer' where id = $1`, [id]); // an app: its page has no Examples tab
    expect((await call(PUT_EXAMPLE, 'PUT', admin.cookie, id)).status).toBe(400);
    const video = await clip(alice.id, { model: 'example-test' }); // Create's tab shows Admin-chosen clips before its fixed samples
    expect((await call(PUT_EXAMPLE, 'PUT', admin.cookie, video)).status).toBe(200);
    expect(await libraryIds(bob.cookie, '?kind=video&example=1')).toContain(video);
  });

  test('a Motion Control clip goes on its own Examples tab: listed there for a member, in the Admin order list, and not under another page', async () => {
    const id = await clip(alice.id, { model: 'example-test' });
    await pool.query(`update jobs set feature = 'motion_control' where id = $1`, [id]);
    expect(await libraryIds(bob.cookie, '?kind=motion_control&example=1')).not.toContain(id);
    expect((await call(PUT_EXAMPLE, 'PUT', admin.cookie, id)).status).toBe(200);
    expect(await libraryIds(bob.cookie, '?kind=motion_control&example=1')).toContain(id);
    expect(await libraryIds(bob.cookie, '?kind=video&example=1')).not.toContain(id);
    const listed = (await (await GET_EXAMPLES(req('/api/examples?feature=motion_control', admin.cookie))).json()) as { examples: { id: string }[] };
    expect(listed.examples.map((e) => e.id)).toContain(id);
  });

  test('an Admin tags an example with a product type, changes and clears it with a later PUT, each change audited; an unknown type is refused', async () => {
    const id = await tryOn(alice.id);
    const put = (body: unknown) => PUT_EXAMPLE(req(`/api/jobs/${id}/example`, admin.cookie, { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
    const typeOf = async () => ((await (await GET_LIBRARY(req('/api/library?kind=try_on&example=1', bob.cookie))).json()) as { clips: { id: string; productType: string | null }[] }).clips.find((c) => c.id === id)?.productType;
    for (const productType of ['shirt', 'Mug', '', 1, ['mug']]) expect((await put({ productType })).status, JSON.stringify(productType)).toBe(400);
    expect(await typeOf()).toBeUndefined(); // a refused one never goes up
    expect(await (await put({ productType: 'mug' })).json()).toEqual({ example: true });
    expect(await typeOf()).toBe('mug');
    expect((await put({ productType: 'tumbler' })).status).toBe(200);
    expect((await put({})).status).toBe(200); // no type given: it stays
    expect(await typeOf()).toBe('tumbler');
    expect((await put({ productType: 'shirt' })).status).toBe(400);
    expect((await put({ productType: null })).status).toBe(200);
    expect(await typeOf()).toBeNull();
    expect((await audits(`job:${id}`)).filter((a) => a.action.startsWith('example.'))).toEqual([
      { actor_id: admin.id, action: 'example.add', old_value: { example: false }, new_value: { example: true, productType: 'mug' } },
      { actor_id: admin.id, action: 'example.type', old_value: { productType: 'mug' }, new_value: { productType: 'tumbler' } },
      { actor_id: admin.id, action: 'example.type', old_value: { productType: 'tumbler' }, new_value: { productType: null } },
    ]);
  });

  test('the check lists the examples of the same feature, those sharing an input photo (same asset or same bytes) first', async () => {
    for (const [a, sha] of [['ex-in-1', 'aaa'], ['ex-in-2', 'bbb'], ['ex-in-3', 'aaa'], ['ex-in-4', 'ccc']] as const) {
      await input(a, alice.id);
      await pool.query('update assets set sha256 = $2 where id = $1', [a, sha]);
    }
    const sameAsset = await tryOn(bob.id, ['ex-in-2']);
    const sameBytes = await tryOn(bob.id, ['ex-in-3']);
    const other = await tryOn(bob.id, ['ex-in-4']);
    const video = await clip(bob.id, { inputs: ['ex-in-2'], model: 'example-test' });
    for (const id of [other, sameAsset, sameBytes]) await call(PUT_EXAMPLE, 'PUT', admin.cookie, id);
    await pool.query('insert into examples (job_id, added_by) values ($1, $2)', [video, admin.id]); // another feature never shows

    const candidate = await tryOn(alice.id, ['ex-in-1', 'ex-in-2']);
    const res = await call(GET_EXAMPLE, 'GET', admin.cookie, candidate);
    expect(res.status).toBe(200);
    const rows = ((await res.json()) as { examples: { id: string; match: string | null }[] }).examples.filter((e) => [sameAsset, sameBytes, other, video].includes(e.id));
    expect(rows.slice(0, 2).map((e) => e.match)).toEqual(['inputs', 'inputs']);
    expect(rows.slice(0, 2).map((e) => e.id).sort()).toEqual([sameAsset, sameBytes].sort());
    expect(rows.slice(2)).toEqual([{ id: other, match: null }].map((e) => expect.objectContaining(e)));
  });

  test('the check flags an example with the same own prompt, and a deleted example leaves the tab', async () => {
    const image = async (userId: string) => {
      const id = await clip(userId, { model: 'example-test' });
      await pool.query(`update jobs set feature = 'image', preset_id = null, prompt = 'a red shirt on a hanger' where id = $1`, [id]);
      return id;
    };
    const shown = await image(bob.id);
    await call(PUT_EXAMPLE, 'PUT', admin.cookie, shown);
    const rows = ((await (await call(GET_EXAMPLE, 'GET', admin.cookie, await image(alice.id))).json()) as { examples: { id: string; match: string | null }[] }).examples;
    expect(rows.find((e) => e.id === shown)?.match).toBe('prompt');

    expect(await libraryIds(alice.cookie, '?kind=image&example=1')).toContain(shown);
    await pool.query('update jobs set deleted_at = now() where id = $1', [shown]);
    expect(await libraryIds(alice.cookie, '?kind=image&example=1')).not.toContain(shown);
  });

  test('an Admin orders a tab: the whole list once, audited; the tab and the Library show that order, one added since first; a stale list gets 409', async () => {
    const marketing = async () => {
      const id = await clip(bob.id, { model: 'example-test' });
      await pool.query(`update jobs set feature = 'marketing', preset_id = null where id = $1`, [id]);
      await call(PUT_EXAMPLE, 'PUT', admin.cookie, id);
      return id;
    };
    const [a, b, c] = [await marketing(), await marketing(), await marketing()];
    const list = async (cookie = admin.cookie) => {
      const res = await GET_EXAMPLES(req('/api/examples?feature=marketing', cookie));
      return res.status === 200 ? ((await res.json()) as { examples: { id: string }[] }).examples.map((e) => e.id) : res.status;
    };
    const order = (ids: unknown, cookie = admin.cookie, feature: unknown = 'marketing') => PUT_EXAMPLES(req('/api/examples', cookie, { method: 'PUT', body: JSON.stringify({ feature, ids }) }));
    expect(await list()).toEqual([c, b, a]); // never ordered: newest first
    expect(await list(alice.cookie)).toBe(403);
    expect((await order([a, b, c], alice.cookie)).status).toBe(403);
    expect((await order([a, b, c], admin.cookie, 'background_changer')).status).toBe(400); // a page without an Examples tab
    expect((await order([a, a, b])).status).toBe(400);

    expect(await (await order([b, a, c])).json()).toEqual({ ids: [b, a, c] });
    expect(await list()).toEqual([b, a, c]);
    expect(await libraryIds(alice.cookie, '?kind=marketing&example=1')).toEqual([b, a, c]);
    expect((await order([b, a, c])).status).toBe(200); // the same order: no second audit
    expect((await audits('feature:marketing')).filter((r) => r.action === 'example.order')).toEqual([
      { actor_id: admin.id, action: 'example.order', old_value: { ids: [c, b, a] }, new_value: { ids: [b, a, c] } },
    ]);

    const d = await marketing();
    expect(await list()).toEqual([d, b, a, c]);
    expect((await order([b, a, c])).status).toBe(409); // read before d came
    expect(await list()).toEqual([d, b, a, c]);
  });
});

describe('DELETE /api/jobs/:id', () => {
  const remove = (cookie: string | undefined, id: string) => DELETE_JOB(req(`/api/jobs/${id}`, cookie, { method: 'DELETE' }), ctx(id));

  test('lets a Member delete their own clip without an audit entry, and the clip leaves the Library and stops streaming', async () => {
    const id = await clip(alice.id);
    expect((await remove(undefined, id)).status).toBe(401);
    const res = await remove(alice.cookie, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, deleted: true });
    expect((await pool.query('select deleted_at is not null as gone from jobs where id = $1', [id])).rows[0].gone).toBe(true);
    expect(await libraryIds(bob.cookie)).not.toContain(id);
    expect((await GET_CONTENT(req(`/api/assets/${id}-video/content`, alice.cookie), ctx(`${id}-video`))).status).toBe(404);
    expect(await audits(`job:${id}`)).toEqual([]);
    expect((await remove(alice.cookie, id)).status).toBe(404); // already deleted
  });

  test('gives Member A 403 for the clip of Member B, which stays in the Library', async () => {
    const id = await clip(bob.id);
    expect((await remove(alice.cookie, id)).status).toBe(403);
    expect((await pool.query('select deleted_at from jobs where id = $1', [id])).rows[0].deleted_at).toBeNull();
    expect(await libraryIds(alice.cookie)).toContain(id);
    expect(await audits(`job:${id}`)).toEqual([]);
  });

  test('lets an Admin delete any clip and audits it when it is another user clip', async () => {
    const id = await clip(bob.id);
    expect((await remove(admin.cookie, id)).status).toBe(200);
    expect(await audits(`job:${id}`)).toEqual([
      { actor_id: admin.id, action: 'clip.delete', old_value: { ownerId: bob.id, deleted: false }, new_value: { ownerId: bob.id, deleted: true } },
    ]);
    const own = await clip(admin.id);
    expect((await remove(admin.cookie, own)).status).toBe(200);
    expect(await audits(`job:${own}`)).toEqual([]);
  });

  test('soft-deletes only the clip video and poster: the inputs it ran from stay, so a later job that names them still reuses all its photos', async () => {
    await input('k-in-1', alice.id);
    await input('k-in-2', alice.id);
    const a = await clip(alice.id, { inputs: ['k-in-1', 'k-in-2'], model: 'seedance-2.5-byteplus' }); // a seeded model the picker does not list, so its counts stay as they are
    const b = await clip(alice.id, { inputs: ['k-in-2', 'k-in-1'], model: 'seedance-2.5-byteplus' });
    expect((await remove(alice.cookie, a)).status).toBe(200);
    expect((await pool.query(`select id from assets where deleted_at is not null and id in ('k-in-1', 'k-in-2', $1, $2, $3, $4) order by id`, [`${a}-video`, `${a}-poster`, `${b}-video`, `${b}-poster`])).rows.map((r) => r.id)).toEqual([`${a}-poster`, `${a}-video`]);
    const images = ((await (await GET_JOB(req(`/api/jobs/${b}`, alice.cookie), ctx(b))).json()) as { images: { id: string }[] }).images;
    expect(images.map((i) => i.id)).toEqual(['k-in-2', 'k-in-1']);
  });

  test('tells reuse what could not come back: how many inputs the job had, its model label, and a store that is hidden since', async () => {
    await input('r-in-1', alice.id);
    await input('r-in-2', alice.id);
    const id = await clip(alice.id, { inputs: ['r-in-1', 'r-in-2'], model: 'seedance-2.5-byteplus' });
    await pool.query(`insert into stores (id, name, code, workspace_id) values ('r-store', 'R Shop', 'R-CODE', 'ws_vet')`);
    await pool.query('update jobs set store_id = $2 where id = $1', [id, 'r-store']);
    const label = (await pool.query(`select label from model_configs where id = 'seedance-2.5-byteplus'`)).rows[0].label;
    const detail = async () => (await (await GET_JOB(req(`/api/jobs/${id}`, alice.cookie), ctx(id))).json()) as { inputCount: number; images: { id: string }[]; modelLabel: string; storeId: string | null; storeLost: boolean };
    expect(await detail()).toMatchObject({ inputCount: 2, modelLabel: label, storeId: 'r-store', storeLost: false });
    await pool.query(`update assets set deleted_at = now() where id = 'r-in-1'`); // a deleted or purged input
    await pool.query(`update stores set hidden = true where id = 'r-store'`);
    const gone = await detail();
    expect(gone).toMatchObject({ inputCount: 2, inputIds: ['r-in-1', 'r-in-2'], modelLabel: label, storeId: null, storeLost: true }); // the ids keep the deleted one's place
    expect(gone.images.map((i) => i.id)).toEqual(['r-in-2']);
  });

  test('refuses a job that is not a Library clip', async () => {
    expect((await remove(alice.cookie, await clip(alice.id, { status: 'running' }))).status).toBe(404);
    expect((await remove(alice.cookie, 'nope')).status).toBe(404);
  });
});

describe('POST /api/jobs/:id/restore', () => {
  const remove = (cookie: string, id: string) => DELETE_JOB(req(`/api/jobs/${id}`, cookie, { method: 'DELETE' }), ctx(id));
  const restore = (cookie: string | undefined, id: string) => RESTORE_JOB(req(`/api/jobs/${id}/restore`, cookie, { method: 'POST' }), ctx(id));

  test('brings the owner clip back with its video and poster, once, and the Examples flag and favourite it had are still there', async () => {
    const id = await clip(alice.id);
    await pool.query(`insert into examples (job_id, added_by) values ($1, $2)`, [id, admin.id]);
    await pool.query(`insert into favorites (user_id, job_id) values ($1, $2)`, [bob.id, id]);
    expect((await restore(undefined, id)).status).toBe(401);
    expect((await restore(alice.cookie, id)).status).toBe(409); // not deleted yet
    expect((await remove(alice.cookie, id)).status).toBe(200);
    expect(await libraryIds(bob.cookie)).not.toContain(id);
    const res = await restore(alice.cookie, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, deleted: false });
    expect((await pool.query(`select count(*)::int as n from jobs j join assets a on a.id in (j.output_asset_id, j.poster_asset_id) where j.id = $1 and (j.deleted_at is not null or a.deleted_at is not null)`, [id])).rows[0].n).toBe(0);
    expect(await libraryIds(bob.cookie)).toContain(id);
    expect((await pool.query('select (select count(*)::int from examples where job_id = $1) as examples, (select count(*)::int from favorites where job_id = $1) as favorites', [id])).rows[0]).toEqual({ examples: 1, favorites: 1 });
    expect(await audits(`job:${id}`)).toEqual([]);
    expect((await restore(alice.cookie, id)).status).toBe(409); // a second undo
  });

  test('gives another Member 403 and leaves the deleted clip deleted; an Admin may restore it, audited', async () => {
    const id = await clip(alice.id);
    expect((await remove(alice.cookie, id)).status).toBe(200);
    expect((await restore(bob.cookie, id)).status).toBe(403);
    expect((await pool.query('select deleted_at is not null as gone from jobs where id = $1', [id])).rows[0].gone).toBe(true);
    expect((await restore(admin.cookie, id)).status).toBe(200);
    expect(await audits(`job:${id}`)).toEqual([
      { actor_id: admin.id, action: 'clip.restore', old_value: { ownerId: alice.id, deleted: true }, new_value: { ownerId: alice.id, deleted: false } },
    ]);
  });

  test('is 404 for a clip of another workspace, a purged clip, a job that is not a clip and an unknown id', async () => {
    const other = await clip(alice.id);
    expect((await remove(alice.cookie, other)).status).toBe(200);
    await pool.query(`insert into workspaces (id, name) values ('ws_restore', 'Partner') on conflict do nothing`);
    await pool.query(`insert into workspace_members (workspace_id, user_id, role) values ('ws_restore', $1, 'member')`, [alice.id]);
    await pool.query(`update jobs set workspace_id = 'ws_restore' where id = $1`, [other]);
    try {
      expect((await restore(alice.cookie, other)).status).toBe(404); // alice acts in the company workspace
      expect((await restore(`${alice.cookie}; cvs_ws=ws_restore`, other)).status).toBe(200);
    } finally {
      await pool.query(`update jobs set workspace_id = 'ws_vet' where id = $1`, [other]);
      await pool.query(`delete from workspace_members where workspace_id = 'ws_restore' and user_id = $1`, [alice.id]);
    }
    const purged = await clip(alice.id);
    await pool.query(`update jobs set deleted_at = now(), purged_at = now(), output_asset_id = null, poster_asset_id = null where id = $1`, [purged]);
    expect((await restore(alice.cookie, purged)).status).toBe(404);
    const running = await clip(alice.id, { status: 'running' });
    await pool.query('update jobs set deleted_at = now() where id = $1', [running]);
    expect((await restore(alice.cookie, running)).status).toBe(404);
    expect((await restore(alice.cookie, 'nope')).status).toBe(404);
  });
});

describe('GET /api/jobs/:id', () => {
  const detail = (cookie: string | undefined, id: string) => GET_JOB(req(`/api/jobs/${id}`, cookie), ctx(id));

  test('gives Reuse the images, preset, prompt, ratio, duration, model and store of a Library clip, to any Member', async () => {
    await input('d-in-1', alice.id);
    await input('d-in-2', alice.id);
    await input('d-in-gone', alice.id);
    await pool.query(`update assets set deleted_at = now() where id = 'd-in-gone'`);
    const id = await clip(alice.id, { inputs: ['d-in-2', 'd-in-gone', 'd-in-1'], storeId: 'store-ok', aspect: '1:1' });
    expect((await detail(undefined, id)).status).toBe(401);
    const res = await detail(bob.cookie, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id, userId: alice.id, status: 'succeeded', error: null, isMock: false, feature: 'video', resolution: null, presetId: 'gentle-push-in', prompt: 'a prompt', enhance: false, enhancedPrompt: null, audio: null, orientation: null, view: null, breed: null, style: null, product: null, name: null, ratio: '1:1', garments: null, pose: null, poseText: null, poseRef: null, faceMatch: null, qc: null, background: null, color: null, swap: null, shot: null, grid: null, effect: null, format: null, hook: null, location: null, brief: null, script: null, roles: null, highlights: null, brand: false, hookText: null, ending: null, endText: null, endTextPos: null, traits: null, durationSec: 8, modelId: 'fal-test',
      storeId: 'store-ok', storeLost: false, modelLabel: 'Fal test', inputCount: 3, inputIds: ['d-in-2', 'd-in-gone', 'd-in-1'], outputAssetId: `${id}-video`, posterAssetId: `${id}-poster`,
      images: [{ id: 'd-in-2', filename: 'in.png', width: null, height: null, mime: 'image/png', durationMs: null }, { id: 'd-in-1', filename: 'in.png', width: null, height: null, mime: 'image/png', durationMs: null }],
      endFrame: null, videoRef: null, clips: [], poseImages: [], batchItems: null,
    });
  });

  test('gives Reuse the end frame and reference audio that still exist, to the creator only', async () => {
    await input('d-end', alice.id);
    for (const [id, ms] of [['d-clip-1', 3000], ['d-clip-gone', 4000], ['d-clip-2', 5000]] as const) {
      await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, duration_ms, workspace_id) values ($1, $2, 'input', $1, 'a.mp3', 'audio/mpeg', 1, $3, 'ws_vet')`, [id, alice.id, ms]);
    }
    await pool.query(`update assets set deleted_at = now() where id = 'd-clip-gone'`);
    const id = await clip(alice.id, { inputs: [] });
    await pool.query(`update jobs set params = $2 where id = $1`, [id, { endAssetId: 'd-end', audioAssetIds: 'd-clip-2,d-clip-gone,d-clip-1' }]);
    expect(await (await detail(alice.cookie, id)).json()).toMatchObject({
      endFrame: { id: 'd-end', filename: 'in.png', mime: 'image/png', durationMs: null },
      clips: [{ id: 'd-clip-2', filename: 'a.mp3', mime: 'audio/mpeg', durationMs: 5000 }, { id: 'd-clip-1', filename: 'a.mp3', mime: 'audio/mpeg', durationMs: 3000 }],
    });
    // A Run takes only the caller's own end frame and audio, so another Member and an Admin get none.
    for (const cookie of [bob.cookie, admin.cookie]) expect(await (await detail(cookie, id)).json()).toMatchObject({ endFrame: null, clips: [] });
    await pool.query(`update assets set deleted_at = now() where id = 'd-end'`);
    expect(await (await detail(alice.cookie, id)).json()).toMatchObject({ endFrame: null });
  });

  test('gives Reuse an end frame that is one of the inputs (a clip that loops) with them, to everyone who gets the inputs, though the creator does not own it', async () => {
    await input('d-loop', bob.id); // a company example's photo, say
    const id = await clip(alice.id, { inputs: ['d-loop'] });
    await pool.query(`update jobs set params = $2 where id = $1`, [id, { endAssetId: 'd-loop' }]);
    for (const cookie of [alice.cookie, bob.cookie, admin.cookie]) {
      expect(await (await detail(cookie, id)).json()).toMatchObject({ images: [{ id: 'd-loop' }], endFrame: { id: 'd-loop', filename: 'in.png', mime: 'image/png' } });
    }
    await pool.query(`update assets set deleted_at = now() where id = 'd-loop'`);
    expect(await (await detail(alice.cookie, id)).json()).toMatchObject({ images: [], endFrame: null });
  });

  test('gives the creator the items of every job of a batch app Run, in the order sent, and anyone else only the job itself', async () => {
    const batch = '0c8a7a0e-9d6e-4a54-8a39-6d1c4c7f2b10';
    // The jobs added for the results run on a model of their own, so the model scores read later in this file stay as they were.
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('batch-test', 'fal', 'x', 'Batch test', '{9:16}', '{8}', 2, '720p', 0.2, '{}', false)`);
    const item = async (params: Record<string, string>, at: string, o: { status?: string; deleted?: boolean; feature?: string; userId?: string; model?: string } = {}) => {
      const id = await clip(o.userId ?? alice.id, { status: o.status, createdAt: at, model: o.model });
      await pool.query(`update jobs set feature = $2, params = $3, deleted_at = case when $4 then now() end where id = $1`, [id, o.feature ?? 'name_swap', { resolution: '1K', ...params }, o.deleted ?? false]);
      return id;
    };
    const max = await item({ name: 'Max', breed: 'Pug', batch }, '2026-11-19T01:00:00Z');
    const bella = await item({ name: 'Bella', breed: 'Pug', batch }, '2026-11-19T01:00:01Z', { status: 'failed' }); // a failed one is part of the Run
    const rio = await item({ name: 'Rio', breed: 'Pug', batch }, '2026-11-19T01:00:01.5Z', { model: 'batch-test' });
    await pool.query('update jobs set purged_at = now() where id = $1', [rio]); // its result is gone
    await item({ name: 'Luna', breed: 'Pug', batch }, '2026-11-19T01:00:02Z', { deleted: true }); // a deleted one is not
    await item({ name: 'Coco', batch: '0c8a7a0e-9d6e-4a54-8a39-6d1c4c7f2b11' }, '2026-11-19T01:00:03Z'); // another Run
    await item({ style: 'oil', batch }, '2026-11-19T01:00:04Z', { feature: 'pet_portrait' }); // another app
    await item({ name: 'Rex', batch }, '2026-11-19T01:00:05Z', { userId: bob.id }); // someone else's job
    const own = (await (await detail(alice.cookie, max)).json()) as { name: string; breed: string; batchItems: unknown };
    expect([own.name, own.breed]).toEqual(['Max', 'Pug']);
    expect(own.batchItems).toEqual([
      { view: null, breed: 'Pug', style: null, product: null, name: 'Max', pose: null, poseText: null, poseRef: null, background: null, color: null, shot: null, id: max, status: 'succeeded', outputAssetId: `${max}-video` },
      { view: null, breed: 'Pug', style: null, product: null, name: 'Bella', pose: null, poseText: null, poseRef: null, background: null, color: null, shot: null, id: bella, status: 'failed', outputAssetId: null },
      { view: null, breed: 'Pug', style: null, product: null, name: 'Rio', pose: null, poseText: null, poseRef: null, background: null, color: null, shot: null, id: rio, status: 'succeeded', outputAssetId: null },
    ]);
    // A Run of more than the 20 jobs History loads: every one, for the select-the-Run button.
    const big = '0c8a7a0e-9d6e-4a54-8a39-6d1c4c7f2b12';
    const all = [];
    for (let i = 0; i < 22; i++) all.push(await item({ breed: 'Pug', batch: big }, `2026-11-19T02:00:${String(i).padStart(2, '0')}Z`, { feature: 'breed_swap', model: 'batch-test' }));
    const run = (await (await detail(alice.cookie, all[21]!)).json()) as { batchItems: { id: string; outputAssetId: string }[] };
    expect(run.batchItems.map((b) => [b.id, b.outputAssetId])).toEqual(all.map((id) => [id, `${id}-video`]));
    expect(await (await detail(bob.cookie, max)).json()).toMatchObject({ name: 'Max', breed: 'Pug', batchItems: null });
    expect(await (await detail(admin.cookie, max)).json()).toMatchObject({ batchItems: null });
  });

  test("gives Reuse a pose generator job's background, and null for a job from before it", async () => {
    const pose = async (params: Record<string, string>) => {
      const id = await clip(alice.id, {});
      await pool.query(`update jobs set feature = 'pose_generator', params = $2 where id = $1`, [id, { resolution: '1K', pose: 'front', ...params }]);
      return id;
    };
    expect(await (await detail(alice.cookie, await pose({ background: 'white' }))).json()).toMatchObject({ pose: 'front', background: 'white' });
    expect(await (await detail(alice.cookie, await pose({}))).json()).toMatchObject({ pose: 'front', background: null });
    // The face score the worker stored against the model photo comes with the job.
    const scored = await pose({});
    await pool.query(`update jobs set face_match = '{"score": 0.72}' where id = $1`, [scored]);
    expect(await (await detail(alice.cookie, scored)).json()).toMatchObject({ faceMatch: { score: 0.72 } });
    // The product check comes as its Fail labels, in the detail and the Library alike, never with the model's notes.
    await pool.query(`update jobs set qc = $2 where id = $1`, [scored, { status: 'flagged', pendingAt: new Date().toISOString(), reasons: ['deformed'], issues: [{ type: 'shape', note: 'secret note' }] }]);
    const checked = await (await detail(alice.cookie, scored)).json();
    expect(checked.qc).toEqual({ status: 'flagged', reasons: ['Sản phẩm biến dạng hoặc thêm chi tiết'] });
    const listed = ((await (await GET_LIBRARY(req('/api/library', bob.cookie))).json()) as { clips: { id: string; qc: unknown }[] }).clips.find((c) => c.id === scored);
    expect(listed?.qc).toEqual(checked.qc);
    expect(JSON.stringify([checked, listed])).not.toContain('secret note');
  });

  test("gives Reuse a pose generator job's pose photo, and the pose photos of its Run that still exist, to the creator only", async () => {
    const batch = '0c8a7a0e-9d6e-4a54-8a39-6d1c4c7f2b20';
    for (const id of ['pr-person', 'pr-keep', 'pr-gone', 'pr-other']) await input(id, alice.id);
    await pool.query(`update assets set deleted_at = now() where id = 'pr-gone'`);
    const pose = async (params: Record<string, string>, inputs: string[], at: string) => {
      const id = await clip(alice.id, { inputs, createdAt: at });
      await pool.query(`update jobs set feature = 'pose_generator', params = $2 where id = $1`, [id, { resolution: '1K', batch, ...params }]);
      return id;
    };
    const first = await pose({ poseRef: 'pr-keep' }, ['pr-person', 'pr-keep'], '2026-11-23T01:00:00Z');
    await pose({ pose: 'front' }, ['pr-person'], '2026-11-23T01:00:01Z');
    await pose({ poseRef: 'pr-gone' }, ['pr-person', 'pr-gone'], '2026-11-23T01:00:02Z');
    await pose({ poseRef: 'pr-other' }, ['pr-person', 'pr-other'], '2026-11-23T01:00:03Z');
    const got = (await (await detail(alice.cookie, first)).json()) as { poseRef: string; poseImages: { id: string; filename: string }[]; batchItems: { poseRef: string | null }[]; images: { id: string }[] };
    expect(got.poseRef).toBe('pr-keep');
    expect(got.batchItems.map((i) => i.poseRef)).toEqual(['pr-keep', null, 'pr-gone', 'pr-other']);
    expect(got.poseImages.map((i) => i.id)).toEqual(['pr-keep', 'pr-other']); // the deleted one is not
    expect(got.images.map((i) => i.id)).toEqual(['pr-person', 'pr-keep']); // the job's own inputs, as ever
    // Another Member gets the one job: its poseRef and the photo among its inputs, none of the Run's.
    expect(await (await detail(bob.cookie, first)).json()).toMatchObject({ poseRef: 'pr-keep', poseImages: [], batchItems: null });
  });

  test('leaves out a store that is hidden now, hides a job that is not a clip from other Members but not from its owner or an Admin, and 404s a deleted one', async () => {
    const hidden = await clip(alice.id, { storeId: 'store-hidden' });
    expect(((await (await detail(alice.cookie, hidden)).json()) as { storeId: string | null }).storeId).toBeNull();
    const failed = await clip(alice.id, { status: 'failed' });
    expect((await detail(bob.cookie, failed)).status).toBe(404);
    expect((await detail(alice.cookie, failed)).status).toBe(200);
    expect((await detail(admin.cookie, failed)).status).toBe(200);
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [hidden]);
    expect((await detail(alice.cookie, hidden)).status).toBe(404);
    expect((await detail(alice.cookie, 'nope')).status).toBe(404);
  });
});

describe('GET /api/models', () => {
  const models = async (cookie: string, query = '?ratio=9:16&durationSec=8') => (await GET_MODELS(req(`/api/models${query}`, cookie))).json() as Promise<{
    models: { id: string; estimateUsd: string; passRate: number | null; supported: boolean; isMock: boolean; score: number }[];
    defaultModelId: string | null;
    monthToDate: { usd: string; provisional: boolean };
    remainingBudgetUsd?: string;
  }>;

  test('lists the enabled models with pass rate and estimated cost, and pre-selects the cheaper one on a tie', async () => {
    await pool.query('delete from verdicts'); // the marks of the earlier tests would move the pass rates
    expect((await GET_MODELS(req('/api/models?ratio=9:16&durationSec=8'))).status).toBe(401);
    expect((await GET_MODELS(req('/api/models?ratio=5:4&durationSec=8', alice.cookie))).status).toBe(400);
    expect((await GET_MODELS(req('/api/models?ratio=9:16', alice.cookie))).status).toBe(400);
    expect((await GET_MODELS(req('/api/models?ratio=9:16&durationSec=', alice.cookie))).status).toBe(400);
    const body = await models(alice.cookie);
    expect(body.models.map((m) => [m.id, m.estimateUsd, m.passRate, m.supported, m.isMock])).toEqual([
      ['cheap-test', '0.8000', 0.8, true, false],
      ['fal-test', '1.6000', 0.8, true, false],
      ['mock-sample', '0.0000', 0.5, true, true],
    ]);
    expect(body.defaultModelId).toBe('cheap-test'); // 80% twice, so the cheaper one
    expect(body.models.map((m) => m.id)).not.toContain('kling-o3-pro'); // disabled
  });

  test('leaves out image models, even enabled ones', async () => {
    await pool.query(`update model_configs set enabled = true where id = 'nano-banana-pro'`);
    try {
      expect((await models(alice.cookie)).models.map((m) => m.id)).not.toContain('nano-banana-pro');
    } finally {
      await pool.query(`update model_configs set enabled = false where id = 'nano-banana-pro'`);
    }
  });

  test('keeps the models that list the feature when ?feature= is given, takes 16:9 for marketing and 16:9, 4:3, 3:4, 21:9 and auto for video', async () => {
    const ids = async (query: string) => (await models(alice.cookie, query)).models.map((m) => m.id);
    expect((await GET_MODELS(req('/api/models?feature=image&ratio=9:16&durationSec=8', alice.cookie))).status).toBe(400);
    for (const r of ['16:9', '4:3', '3:4', '21:9', 'auto']) expect((await GET_MODELS(req(`/api/models?feature=video&ratio=${r}&durationSec=8`, alice.cookie))).status, r).toBe(200);
    expect((await GET_MODELS(req('/api/models?feature=video&ratio=5:4&durationSec=8', alice.cookie))).status).toBe(400);
    for (const r of ['21:9', 'auto']) expect((await GET_MODELS(req(`/api/models?feature=marketing&ratio=${r}&durationSec=8`, alice.cookie))).status, r).toBe(400);
    expect((await GET_MODELS(req('/api/models?feature=marketing&ratio=3:4&durationSec=8', alice.cookie))).status).toBe(400);
    await pool.query(`update model_configs set features = '{video,marketing}' where id = 'fal-test'`);
    await pool.query(`update model_configs set features = '{marketing}' where id = 'cheap-test'`);
    try {
      expect(await ids('?feature=marketing&ratio=16:9&durationSec=8')).toEqual(['cheap-test', 'fal-test']);
      expect(await ids('?feature=video&ratio=9:16&durationSec=8')).toEqual(['fal-test', 'mock-sample']);
      expect(await ids('?ratio=9:16&durationSec=8')).toEqual(['cheap-test', 'fal-test', 'mock-sample']); // no filter: every video model
    } finally {
      await pool.query(`update model_configs set features = '{video}' where id in ('fal-test', 'cheap-test')`);
    }
  });

  test('flags models that lack the ratio or duration, and counts every mark, including those of deleted clips', async () => {
    expect((await models(alice.cookie, '?ratio=1:1&durationSec=10')).models.map((m) => [m.id, m.supported])).toEqual([['cheap-test', false], ['fal-test', true], ['mock-sample', false]]);
    const id = await clip(alice.id, { model: 'fal-test' });
    await pool.query(`insert into verdicts (id, job_id, output_asset_id, verdict, fault, marked_by) values ('m1', $1, $2, 'pass', null, $3)`, [id, `${id}-video`, alice.id]);
    expect((await models(alice.cookie)).models.find((m) => m.id === 'fal-test')?.passRate).toBeCloseTo(9 / 11);
    // 9/11 beats 8/10 on pass rate, but the failed real fal-test job of the earlier tests (1 of 14) costs it the score: (9 + 2) / (11 + 4) x 17/18 = 69 against (8 + 2) / (10 + 4) = 71.
    const after = await models(alice.cookie);
    expect(after.models.map((m) => [m.id, m.score])).toEqual([['cheap-test', 71], ['fal-test', 69], ['mock-sample', 50]]);
    expect(after.defaultModelId).toBe('cheap-test');
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [id]);
    expect((await models(alice.cookie)).models.find((m) => m.id === 'fal-test')?.passRate).toBeCloseTo(9 / 11);
  });

  test('shows the remaining monthly budget to an Admin only', async () => {
    // The video budget: the image and apps features (the images of the Library tests) have their own.
    const used = (await pool.query(`select coalesce(sum(usd), 0)::text as usd from cost_entries ce where month = to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM') and not exists (select 1 from jobs j where j.id = ce.job_id and j.feature not in ('video', 'marketing'))`)).rows[0].usd;
    const member = await models(alice.cookie);
    expect(member).not.toHaveProperty('remainingBudgetUsd');
    const adminBody = await models(admin.cookie);
    expect(Number(adminBody.remainingBudgetUsd)).toBeCloseTo(200 - Number(used), 4);
  });

  test('takes a Smart Remake llm row off the remaining budget as the caps count it, and an Enhance llm row not', async () => {
    const erin = await newUser('erin@example.test', 'Erin'); // no jobs, so only the company month can refuse
    const enhanced = await clip(alice.id);
    const remaining = async () => (await models(admin.cookie)).remainingBudgetUsd!;
    const before = await remaining();
    await bookLlm(pool, { enhance: enhanced }, { costUsd: 0.5, provider: 'fal', model: 'm' });
    expect(await remaining()).toBe(before);
    await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, workspace_id) values ('budget-an', $1, 'team-unassigned', 's', 'succeeded', 'ws_vet')`, [alice.id]);
    await pool.query(`insert into remakes (id, user_id, team_id, analysis_id, shots, workspace_id) values ('budget-rm', $1, 'team-unassigned', 'budget-an', '[1]', 'ws_vet')`, [alice.id]);
    await bookLlm(pool, { remake: 'budget-rm', step: '1:video' }, { costUsd: 3, provider: 'fal', model: 'm' });
    const after = await remaining();
    expect(Number(after)).toBeCloseTo(Number(before) - 3, 4);
    expect(await checkCaps(pool, erin.id, after)).toBeNull(); // what the display says is left still fits
    expect(await checkCaps(pool, erin.id, (Number(after) + 0.0001).toFixed(4))).toBe('monthly_usd');
  });

  test('gives a Member their own month-to-date total, provisional while a job has no closing row', async () => {
    const dave = await newUser('dave@example.test', 'Dave');
    expect((await models(dave.cookie)).monthToDate).toEqual({ usd: '0.0000', provisional: false });
    const running = await clip(dave.id, { status: 'running' });
    expect((await models(dave.cookie)).monthToDate).toEqual({ usd: '1.6000', provisional: true });
    await pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, is_final, workspace_id)
       select 'actual_adjustment', 0.4, month, day, user_id, team_id, job_id, true, workspace_id from cost_entries where job_id = $1 and kind = 'estimate'`,
      [running],
    );
    expect((await models(dave.cookie)).monthToDate).toEqual({ usd: '2.0000', provisional: false });
  });
});

describe('download name', () => {
  test('is YYYYMMDD-<creator-slug>-<id>.mp4 with the ICT day, diacritics folded and a fallback slug', () => {
    expect(downloadName('20261023', 'Nguyễn Văn Đạt', 'abcdef12-3456')).toBe('20261023-nguyen-van-dat-abcdef12.mp4');
    expect(downloadName('20261023', 'Đặng  Thị-Ánh!', 'abcdef12-3456')).toBe('20261023-dang-thi-anh-abcdef12.mp4');
    expect(downloadName('20261023', '???', 'abcdef12-3456')).toBe('20261023-user-abcdef12.mp4');
  });

  test("adds a batch job's item as its History card names it (itemLabel), folded to ASCII and capped", () => {
    const name = (params: Record<string, string>) => downloadName('20261119', 'Mai', 'ab12cd34-5678', 'png', itemLabel(params));
    expect(name({ breed: 'Golden Retriever', resolution: '1K' })).toBe('20261119-mai-golden-retriever-ab12cd34.png');
    expect(name({ view: 'three-quarter-left' })).toBe('20261119-mai-goc-3-4-trai-ab12cd34.png');
    expect(name({ style: 'watercolor' })).toBe('20261119-mai-mau-nuoc-ab12cd34.png');
    expect(name({ product: 'mug' })).toBe('20261119-mai-coc-su-11-oz-ab12cd34.png');
    expect(name({ name: 'Đậu Hũ', breed: 'Pug' })).toBe('20261119-mai-dau-hu-pug-ab12cd34.png'); // the name swap: the name, then its breed
    expect(name({ pose: 'hand-on-hip', batch: 'b' })).toBe('20261119-mai-tay-chong-hong-ab12cd34.png'); // the pose generator: the pose, or its own words as such
    expect(name({ poseText: 'ngồi trên ghế', batch: 'b' })).toBe('20261119-mai-tu-the-tu-ta-ab12cd34.png');
    expect(name({ color: '#1F2A44', batch: 'b' })).toBe('20261119-mai-navy-ab12cd34.png'); // product recolor: the colour's name, or its code
    expect(name({ color: '#2E8B57', batch: 'b' })).toBe('20261119-mai-ma-2e8b57-ab12cd34.png');
    expect(name({ shot: 'parents-day', batch: 'b' })).toBe('20261119-mai-ngay-cua-me-ngay-cua-cha-ab12cd34.png'); // the listing set: the shot
    // No item, an empty one, one with no letters or an id no app knows: the name stays as before.
    for (const params of [{}, { resolution: '1K', brief: 'a dog' }, { breed: '' }, { name: '???' }, { view: 'under' }] as Record<string, string>[]) expect(name(params)).toBe('20261119-mai-ab12cd34.png');
    expect(name({ name: `${'a'.repeat(59)} b` })).toBe(`20261119-mai-${'a'.repeat(59)}-ab12cd34.png`); // capped at 60, no dash left hanging
  });

  test('names the downloaded video of a Library clip for another Member, and leaves other assets alone', async () => {
    const id = await clip(alice.id, { id: 'abcdef12-dl', createdAt: '2026-10-22T17:30:00Z' });
    await putObject(`assets/${id}-video`, new Uint8Array(10), 'video/mp4');
    await putObject(`assets/${id}-poster`, new Uint8Array(10), 'image/jpeg');
    const download = async (asset: string) => {
      const details = await GET_ASSET(req(`/api/assets/${asset}`, bob.cookie), ctx(asset));
      expect(details.status).toBe(200);
      const res = await GET_DOWNLOAD(req(((await details.json()) as { downloadUrl: string }).downloadUrl, bob.cookie), ctx(asset));
      expect(res.status).toBe(200);
      await res.arrayBuffer();
      return res.headers.get('content-disposition');
    };
    expect(await download(`${id}-video`)).toContain('attachment; filename="20261023-nguyen-van-dat-abcdef12.mp4"');
    expect(await download(`${id}-poster`)).toContain(`attachment; filename="${id}-poster"`);
    // A batch job's item, as the Library and the zip name it.
    const pug = await clip(alice.id, { id: 'ef56ab12-pug', createdAt: '2026-10-22T17:30:00Z' });
    await pool.query(`update jobs set params = '{"breed": "Pug", "resolution": "1K"}' where id = $1`, [pug]);
    await putObject(`assets/${pug}-video`, new Uint8Array(10), 'video/mp4');
    expect(await download(`${pug}-video`)).toContain('attachment; filename="20261023-nguyen-van-dat-pug-ef56ab12.mp4"');
  });

  test('lets Members read the video, poster and inputs of a Library clip but not the input of an unfinished job', async () => {
    await input('r-in-clip', alice.id);
    await input('r-in-queued', alice.id);
    const done = await clip(alice.id, { inputs: ['r-in-clip'] });
    await clip(alice.id, { status: 'queued', inputs: ['r-in-queued'] });
    const status = async (asset: string) => (await GET_CONTENT(req(`/api/assets/${asset}/content`, bob.cookie, { headers: { range: 'bytes=0-0' } }), ctx(asset))).status;
    expect(await status('r-in-queued')).toBe(403);
    // The assets exist in the database only, so a readable one reaches MinIO and fails there instead of with 403.
    await putObject('assets/r-in-clip', new Uint8Array(1), 'image/png');
    await putObject(`assets/${done}-video`, new Uint8Array(10), 'video/mp4');
    expect(await status('r-in-clip')).toBe(206);
    expect(await status(`${done}-video`)).toBe(206);
  });

  test('gives a Member 403 for the input of another user deleted clip and for another user upload no job ever used', async () => {
    await input('r-in-deleted', alice.id);
    await input('r-in-private', alice.id);
    const gone = await clip(alice.id, { inputs: ['r-in-deleted'] });
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [gone]);
    for (const asset of ['r-in-deleted', 'r-in-private']) {
      expect((await GET_CONTENT(req(`/api/assets/${asset}/content`, bob.cookie), ctx(asset))).status).toBe(403);
    }
  });
});

// Last, so its jobs do not shift the counts the tests above expect.
describe('GET /api/jobs?mine clips', () => {
  test('reports the video clips the caller made today against the daily clip cap, as the Run caps count them', async () => {
    const clips = async () => ((await (await GET_MINE(req('/api/jobs?mine', alice.cookie))).json()) as { clips: { today: number; cap: number } }).clips;
    const before = await clips();
    await clip(alice.id);
    const refunded = await clip(alice.id, { status: 'failed' });
    await pool.query(`insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, is_final, workspace_id) select 'actual_adjustment', -1.6, month, day, user_id, team_id, job_id, true, workspace_id from cost_entries where job_id = $1`, [refunded]); // failed with 0 USD booked does not count
    await clip(alice.id, { createdAt: '2026-01-01T00:00:00Z' }); // another day
    await clip(bob.id);
    const cap = (await pool.query(`select member_daily_clip_cap from settings where id = 1`)).rows[0].member_daily_clip_cap;
    expect(await clips()).toEqual({ today: before.today + 1, cap });
  });
});

describe('bestClips', () => {
  test('per model, the real Pass clip with the most favourites, then the newest; an image gives its still', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values
         ('best-video', 'fal', 'x', 'Best video', '{9:16}', '{8}', 2, '720p', 0.2, '{}', true), ('best-image', 'fal', 'x', 'Best image', '{9:16}', '{8}', 2, '720p', 0.2, '{}', true),
         ('best-none', 'fal', 'x', 'Best none', '{9:16}', '{8}', 2, '720p', 0.2, '{}', true)`,
    );
    const mark = (id: string, verdict: 'pass' | 'fail') =>
      pool.query(`insert into verdicts (id, job_id, output_asset_id, verdict, fault, marked_by) values ($1, $1, $2, $3, $4, $5)`, [id, `${id}-video`, verdict, verdict === 'fail' ? 'other' : null, admin.id]);
    const old = await clip(alice.id, { model: 'best-video', createdAt: '2026-01-01T00:00:00Z' });
    const newer = await clip(alice.id, { model: 'best-video', createdAt: '2026-02-01T00:00:00Z' });
    const unmarked = await clip(alice.id, { model: 'best-video' });
    const failed = await clip(alice.id, { model: 'best-video' });
    const deleted = await clip(alice.id, { model: 'best-video' });
    const mock = await clip(alice.id, { model: 'best-video' });
    const tryOn = await clip(alice.id, { model: 'best-video' });
    await pool.query(`update jobs set feature = 'try_on' where id = $1`, [tryOn]); // a staff photo result never shows on Explore
    for (const id of [old, newer, deleted, mock, tryOn]) await mark(id, 'pass');
    await mark(failed, 'fail');
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [deleted]);
    await pool.query(`update jobs set is_mock = true where id = $1`, [mock]);
    await pool.query('insert into favorites (user_id, job_id) values ($1, $2), ($3, $2)', [alice.id, unmarked, bob.id]); // favourites alone do not qualify
    expect((await bestClips('ws_vet')).get('best-video')).toEqual({ video: `/api/assets/${newer}-video/content`, poster: `/api/assets/${newer}-poster/thumb` });
    await pool.query('insert into favorites (user_id, job_id) values ($1, $2)', [bob.id, old]);
    expect((await bestClips('ws_vet')).get('best-video')?.video).toBe(`/api/assets/${old}-video/content`); // the favourite outranks the newer one
    await pool.query(`update verdicts set featured = true where job_id = $1`, [newer]);
    expect((await bestClips('ws_vet')).get('best-video')?.video).toBe(`/api/assets/${newer}-video/content`); // a featured Pass outranks favourites

    const image = await clip(alice.id, { model: 'best-image' });
    await pool.query(`update jobs set feature = 'image' where id = $1`, [image]);
    await pool.query(`update assets set mime = 'image/png' where id = $1`, [`${image}-video`]);
    await mark(image, 'pass');
    await clip(alice.id, { model: 'best-none' });
    const best = await bestClips('ws_vet');
    expect(best.get('best-image')).toEqual({ video: null, poster: `/api/assets/${image}-poster/thumb` }); // an image's preview
    expect(best.has('best-none')).toBe(false);
    await pool.query('update jobs set poster_asset_id = null where id = $1', [image]); // an image from before previews shows itself
    expect((await bestClips('ws_vet')).get('best-image')).toEqual({ video: null, poster: `/api/assets/${image}-video/thumb` });
  });

  test('a clip made by a system account is no model card clip unless an Admin made it an example, like the Library', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values
         ('best-system', 'fal', 'x', 'Best system', '{9:16}', '{8}', 2, '720p', 0.2, '{}', true)`,
    );
    const robot = await newUser('best-system@example.test', 'Best robot');
    await pool.query('update users set system = true where id = $1', [robot.id]);
    const own = await clip(robot.id, { model: 'best-system', createdAt: '2026-03-01T00:00:00Z' });
    await pool.query(`insert into verdicts (id, job_id, output_asset_id, verdict, marked_by) values ($1, $1, $2, 'pass', $3)`, [own, `${own}-video`, admin.id]);
    expect((await bestClips('ws_vet')).has('best-system')).toBe(false);
    await pool.query('insert into examples (job_id, added_by) values ($1, $2)', [own, admin.id]);
    expect((await bestClips('ws_vet')).get('best-system')?.video).toBe(`/api/assets/${own}-video/content`);
  });
});

describe('system accounts in the Library (owner decision 2026-11-20)', () => {
  type Body = { clips: { id: string; creator: { id: string; name: string; system: boolean } }[]; creators: { id: string }[]; stores: { id: string }[]; ratios: string[]; unmarked: number };
  const library = async (cookie: string, query = '') => (await (await GET_LIBRARY(req(`/api/library${query}`, cookie))).json()) as Body;
  const sysIds = async (cookie: string, query = '') => (await libraryIds(cookie, query)).filter((id) => id.startsWith('sys-')).sort();
  let sys: Awaited<ReturnType<typeof newUser>>;
  let sysEx: Awaited<ReturnType<typeof newUser>>;

  beforeAll(async () => {
    sys = await newUser('system@example.test', 'Test Account');
    sysEx = await newUser('system-example@example.test', 'Demo Account');
    await pool.query('update users set system = true where id = any($1)', [[sys.id, sysEx.id]]);
    await pool.query(`insert into stores (id, name, code, hidden, workspace_id) values ('store-sys', 'System store', 'SYS-LIB', false, 'ws_vet')`);
    // A switched-off model of their own, so these clips leave the model scores alone.
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('sys-model', 'fal', 'x', 'System accounts', '{9:16}', '{8}', 2, '720p', 0.1, '{}', false)`,
    );
  });

  test("leaves a system account's live clip out for a member and, by default, for an Admin; an Admin's ?system=1 shows it marked, a member's does not", async () => {
    const hidden = await clip(sys.id, { id: 'sys-live', model: 'sys-model' });
    const staff = await clip(alice.id, { id: 'sys-staff', model: 'sys-model' });
    expect(await sysIds(bob.cookie)).toEqual([staff]);
    expect(await sysIds(admin.cookie)).toEqual([staff]);
    expect(await sysIds(bob.cookie, '?system=1')).toEqual([staff]);
    expect(await sysIds(sys.cookie)).toEqual([staff]); // nor in its own Library: only its History lists it
    expect(await sysIds(admin.cookie, '?system=1')).toEqual([hidden, staff].sort());
    const shown = (await library(admin.cookie, '?system=1')).clips;
    expect(shown.find((c) => c.id === hidden)?.creator).toEqual({ id: sys.id, name: 'Test Account', system: true });
    expect(shown.find((c) => c.id === staff)?.creator.system).toBe(false);
    expect((await library(admin.cookie)).clips.every((c) => c.creator.system === false)).toBe(true);
    expect((await GET_LIBRARY(req('/api/library?system=2', admin.cookie))).status).toBe(400);
  });

  test('the creator, store and ratio filters and the unmarked count leave out a system account with no example', async () => {
    const before = await library(admin.cookie);
    await clip(sys.id, { id: 'sys-filters', model: 'sys-model', storeId: 'store-sys' });
    await pool.query(`update jobs set aspect = '8:1' where id = 'sys-filters'`); // a shape no other live item has
    for (const cookie of [admin.cookie, bob.cookie]) {
      const body = await library(cookie);
      expect(body.creators.map((c) => c.id)).not.toContain(sys.id);
      expect(body.stores.map((s) => s.id)).not.toContain('store-sys');
      expect(body.ratios).not.toContain('8:1');
    }
    expect((await library(admin.cookie)).unmarked).toBe(before.unmarked);
    const all = await library(admin.cookie, '?system=1');
    expect(all.creators.map((c) => c.id)).toContain(sys.id);
    expect(all.stores.map((s) => s.id)).toContain('store-sys');
    expect(all.ratios).toContain('8:1');
    expect(all.unmarked).toBeGreaterThan(before.unmarked);
    expect(await sysIds(admin.cookie, `?creator=${sys.id}`)).toEqual([]);
  });

  test("shows a system account's clip that an Admin put on an Examples tab to everyone, and lists that account as a creator", async () => {
    const example = await clip(sysEx.id, { id: 'sys-example', model: 'sys-model' });
    const other = await clip(sysEx.id, { id: 'sys-not-example', model: 'sys-model' });
    expect(await sysIds(bob.cookie, `?creator=${sysEx.id}`)).toEqual([]);
    await pool.query('insert into examples (job_id, added_by) values ($1, $2)', [example, admin.id]);
    for (const cookie of [bob.cookie, admin.cookie]) {
      expect(await sysIds(cookie, `?creator=${sysEx.id}`)).toEqual([example]);
      expect((await library(cookie)).creators.map((c) => c.id)).toContain(sysEx.id);
    }
    expect(await sysIds(bob.cookie, '?example=1')).toEqual([example]);
    expect(await sysIds(admin.cookie, `?creator=${sysEx.id}&system=1`)).toEqual([example, other].sort());
  });

  test('system=0 leaves out every result of a system account, an Examples one too, for a member and an Admin', async () => {
    const example = await clip(sysEx.id, { id: 'sys-zero-example', model: 'sys-model' });
    await pool.query('insert into examples (job_id, added_by) values ($1, $2)', [example, admin.id]);
    const staff = await clip(alice.id, { id: 'sys-zero-staff', model: 'sys-model' });
    for (const cookie of [bob.cookie, admin.cookie]) {
      expect(await sysIds(cookie)).toContain(example);
      const ids = await sysIds(cookie, '?system=0');
      expect(ids).toContain(staff);
      expect(ids).not.toContain(example);
      const body = await library(cookie, '?system=0');
      expect(body.creators.map((c) => c.id)).not.toContain(sysEx.id);
      expect(body.clips.every((c) => c.creator.id !== sys.id && c.creator.id !== sysEx.id)).toBe(true);
    }
  });
});
