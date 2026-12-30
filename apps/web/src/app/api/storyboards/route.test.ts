// The storyboard app's API against a disposable database and bucket on the compose Postgres and MinIO (`pnpm services:up`): who may read and change a board,
// the claims that keep parallel renders, retries and redos from making a job twice, the price and cap checks of a render, and that every refusal makes no job and
// books nothing. No worker runs: the write and the join are the worker's (apps/worker/src/storyboard.test.ts), so a test sets job states in SQL as the worker would.
import { randomBytes, randomUUID } from 'node:crypto';
import { DeleteBucketCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';
process.env.S3_BUCKET = `cvs-test-${randomBytes(6).toString('hex')}`;
delete process.env.REA_ANALYZE_ENABLED;
delete process.env.REA_REMAKE_ENABLED;

const { auth, pool } = await import('@/lib/auth');
const { newPat } = await import('@/lib/agent-access');
const { boss, stopBoss } = await import('@/lib/queue');
const { bucketName, deleteObject, ensureBucket, putObject, s3 } = await import('@/lib/storage');
const { clipModels, IMAGES_FULL, MODEL_OFF, patchScene, sceneImageModel, STALE, writesToday } = await import('@/lib/storyboard');
const { falBalance } = await import('@/lib/provider-credit');
const { CAP_MESSAGES } = await import('@/lib/caps');
const { STORYBOARD_ANCHOR, STORYBOARD_KEEP, STORYBOARD_WRITES_PER_DAY } = await import('@cvs/core/storyboard');
const list = await import('./route');
const one = await import('./[id]/route');
const rewrite = await import('./[id]/rewrite/route');
const images = await import('./[id]/images/route');
const render = await import('./[id]/render/route');
const join = await import('./[id]/join/route');
const clip = await import('./[id]/scenes/[key]/clip/route');
const seamless = await import('./[id]/seamless/route');
const jobsRoute = await import('@/app/api/jobs/route');

const PASSWORD = 'correct-horse-battery';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
let cookie = '';
let otherCookie = '';
let userId = '';
let otherId = '';

const call = (path: string, method = 'GET', body?: unknown, c = cookie) =>
  new Request(`http://localhost${path}`, { method, headers: { cookie: c, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const errorOf = async (res: Response) => ((await res.clone().json()) as { error: string }).error;
const jobsOf = async (batch: string) => (await pool.query(`select id, feature, model, status, retry_of, params from jobs where params->>'batch' = $1 order by created_at, id`, [batch])).rows;
const ledgerOf = async (batch: string) => (await pool.query(`select c.kind, c.usd::text from cost_entries c join jobs j on j.id = c.job_id where j.params->>'batch' = $1`, [batch])).rows;
const boardOf = async (id: string) => (await pool.query('select status, rev, scenes, model_id, duration_s, rendered_at from storyboards where id = $1', [id])).rows[0];
const sent = async (jobId: string) => (await pool.query('select prompt, input_asset_ids from jobs where id = $1', [jobId])).rows[0] as { prompt: string; input_asset_ids: string[] };
const inputs = async () => (await pool.query(`select count(*)::int as n from assets where kind = 'input'`)).rows[0].n as number;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const doRender = (id: string, body: unknown, c = cookie) => render.POST(call(`/api/storyboards/${id}/render`, 'POST', body, c), ctx(id));
const doSeamless = (id: string, body: unknown, c = cookie) => seamless.POST(call(`/api/storyboards/${id}/seamless`, 'POST', body, c), ctx(id));
const doImages = (id: string, body: unknown) => images.POST(call(`/api/storyboards/${id}/images`, 'POST', body), ctx(id));
const doClip = (id: string, key: string, body: unknown) => clip.POST(call(`/api/storyboards/${id}/scenes/${key}/clip`, 'POST', body), { params: Promise.resolve({ id, key }) });
const doPatch = (id: string, body: unknown, c = cookie) => one.PATCH(call(`/api/storyboards/${id}`, 'PATCH', body, c), ctx(id));

let seq = 0;
/** A finished scene still of `owner`: an output image in the bucket and its succeeded image job in `batch`. */
async function still(owner: string, batch: string, aspect: string): Promise<{ jobId: string; assetId: string }> {
  const n = ++seq;
  const assetId = `sb-out-${n}`;
  const jobId = `sb-img-${n}`;
  await putObject(`assets/${assetId}`, PNG, 'image/png');
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, $2, 'output', $3, 'still.png', 'image/png', $4, 'ws_vet')`, [assetId, owner, `assets/${assetId}`, PNG.length]);
  await pool.query(
    `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, status, output_asset_id, workspace_id)
     values ($1, $2, 'team-unassigned', 'image', 'sb-image', 'fal', 'p', $3, 0, $4, '{prod}', 'succeeded', $5, 'ws_vet')`,
    [jobId, owner, aspect, JSON.stringify({ resolution: '1K', batch }), assetId],
  );
  return { jobId, assetId };
}

/** A board of `owner` in `status` with `scenes` scenes, each with a finished still unless `stills` is false. */
async function board(o: { scenes?: number; status?: string; stills?: boolean; owner?: string; model?: string; durationSec?: number; rev?: number } = {}): Promise<{ id: string; imageBatch: string; keys: string[] }> {
  const id = randomUUID();
  const imageBatch = randomUUID();
  const owner = o.owner ?? userId;
  const scenes = [];
  for (let i = 0; i < (o.scenes ?? 3); i++) {
    const s = o.stills === false ? undefined : await still(owner, imageBatch, '9:16');
    scenes.push({ key: `k${++seq}`, vi: `Scene ${i + 1}`, image: `the product on a table, take ${i + 1}`, motion: `slow push-in ${i + 1}`, redos: 0, ...(s && { imageJobId: s.jobId }) });
  }
  await pool.query(
    `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, product_asset_id, idea, aspect, model_id, duration_s, status, scenes, rev)
     select $1, $2, $3, u.team_id, 'ws_vet', 'prod', 'a cosy hoodie for winter', '9:16', $4, $5, $6, $7, $8 from users u where u.id = $3`,
    [id, imageBatch, owner, o.model ?? 'sb-clip', o.durationSec ?? 5, o.status ?? 'draft', JSON.stringify(scenes), o.rev ?? 0],
  );
  return { id, imageBatch, keys: scenes.map((s) => s.key) };
}

/** Rendered: the board's clips as jobs the render route made, settled by hand to `statuses` (in scene order). */
async function rendered(statuses: string[]): Promise<{ id: string; keys: string[]; clips: string[] }> {
  const b = await board({ scenes: statuses.length });
  const res = await doRender(b.id, { rev: 0, maxUsd: 10 });
  expect(res.status).toBe(201);
  const clips = (await jobsOf(b.id)).map((j) => j.id as string);
  for (const [i, s] of statuses.entries()) await pool.query(`update jobs set status = $2 where id = $1`, [clips[i], s]);
  return { id: b.id, keys: b.keys, clips };
}

beforeAll(async () => {
  await ensureBucket();
  // Only this file's models: a silent 9:16/1:1 clip row at $0.025/s (5 s = $0.125), a pair of duplicates whose cheaper row a test turns off, and one image row.
  await pool.query(`update model_configs set enabled = false where kind in ('video', 'image')`);
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled, twin_of) values
       ('sb-clip', 'fal', 'x-clip', 'Clip 480p', '{9:16,1:1}', '{5,10}', 1, '480p', 0.025, '{}', true, null),
       ('sb-cheap', 'fal', 'x-cheap', 'Cheap', '{9:16}', '{5}', 1, '720p', 0.02, '{}', true, null),
       ('sb-dear', 'fal', 'x-dear', 'Dear', '{9:16}', '{4,6}', 1, '720p', 0.03, '{}', true, 'sb-cheap')`,
  );
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, image_prices, sources, enabled) values
       ('sb-image', 'fal', 'x-image', 'Still', 'image', '{image}', '{9:16,1:1,16:9}', '{}', 2, '{"1K": "0.0420", "2K": "0.0800"}', '{}', true)`,
  );
  await pool.query('update settings set member_daily_usd_cap = 1000, member_monthly_usd_cap = 1000, monthly_cap_usd = 1000, features_monthly_cap_usd = 1000, member_daily_clip_cap = 1000 where id = 1');
  userId = (await auth.api.createUser({ body: { email: 'member@example.test', name: 'Member', password: PASSWORD, role: 'member' } })).user.id;
  otherId = (await auth.api.createUser({ body: { email: 'other@example.test', name: 'Other', password: PASSWORD, role: 'member' } })).user.id;
  const signIn = async (email: string) =>
    (await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  cookie = await signIn('member@example.test');
  otherCookie = await signIn('other@example.test');
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('prod', $1, 'input', 'assets/prod', 'hoodie.png', 'image/png', 1, 'ws_vet')`, [userId]);
  await pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ('p-hoodie', $1, 'ws_vet', 'Winter hoodie', '{prod}')`, [userId]);
});

beforeEach(async () => {
  // Each test starts with no clips today, so a render's daily slots are its own.
  await pool.query(`update jobs set created_at = created_at - interval '2 days' where feature = 'video'`);
});

afterAll(async () => {
  try {
    await stopBoss();
    const Bucket = bucketName();
    const { Contents = [] } = await s3().send(new ListObjectsV2Command({ Bucket }));
    if (Contents.length) await s3().send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key: Key! })) } }));
    await s3().send(new DeleteBucketCommand({ Bucket }));
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

describe('POST /api/storyboards', () => {
  test('starts a board in writing on the cheapest clip model, with the shelf product name and a write sent, with the REA flags off', async () => {
    expect([process.env.REA_ANALYZE_ENABLED, process.env.REA_REMAKE_ENABLED]).toEqual([undefined, undefined]);
    const res = await list.POST(call('/api/storyboards', 'POST', { idea: '  a cosy hoodie for winter  ', productAssetId: 'prod', aspect: '9:16' }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await pool.query('select idea, aspect, model_id, duration_s, status, product_name from storyboards where id = $1', [id])).rows[0]).toEqual({
      idea: 'a cosy hoodie for winter', aspect: '9:16', model_id: 'sb-cheap', duration_s: 5, status: 'writing', product_name: 'Winter hoodie',
    });
    expect((await pool.query(`select data from pgboss.job where name = 'storyboard'`)).rows.map((r) => r.data)).toContainEqual({ id, step: 'write' });
    const listed = (await (await list.GET(call('/api/storyboards'))).json()) as { boards: { id: string }[] };
    expect(listed.boards.map((b) => b.id)).toContain(id);
  });

  test('refuses a bad idea, shape or photo, and the write after the day’s limit with 429', async () => {
    // A member of their own, as the ledger is append-only and the day's writes stay counted.
    const writer = (await auth.api.createUser({ body: { email: 'writer@example.test', name: 'Writer', password: PASSWORD, role: 'member' } })).user.id;
    const writerCookie = (await auth.api.signInEmail({ body: { email: 'writer@example.test', password: PASSWORD }, asResponse: true })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('prod-w', $1, 'input', 'assets/prod-w', 'mug.png', 'image/png', 1, 'ws_vet')`, [writer]);
    const post = (body: object) => list.POST(call('/api/storyboards', 'POST', { idea: 'x', productAssetId: 'prod-w', aspect: '9:16', ...body }, writerCookie));
    expect((await post({ idea: '' })).status).toBe(400);
    expect((await post({ idea: 'x'.repeat(501) })).status).toBe(400);
    expect((await post({ aspect: '4:3' })).status).toBe(400);
    expect((await post({ productAssetId: 'nope' })).status).toBe(404);
    expect((await post({ productAssetId: 'prod' })).status).toBe(403); // another member's photo
    // The writes today are the booked ones plus the boards still writing: one board and 29 booked writes fill the day.
    expect((await post({})).status).toBe(201);
    const ref = randomUUID();
    for (let i = 0; i < STORYBOARD_WRITES_PER_DAY - 1; i++) {
      await pool.query(
        `insert into cost_entries (kind, usd, month, day, user_id, team_id, is_final, ref, workspace_id)
         select 'llm', 0.001, to_char(now(), 'YYYY-MM'), current_date, id, team_id, true, $2, 'ws_vet' from users where id = $1`,
        [writer, `llm:storyboard:${ref}:write:${i}`],
      );
    }
    const full = await post({});
    expect([full.status, await errorOf(full)]).toEqual([429, `Bạn đã viết ${STORYBOARD_WRITES_PER_DAY} kịch bản hôm nay, mức tối đa một ngày. Hãy quay lại vào ngày mai.`]);
    expect((await pool.query('select count(*)::int as n from storyboards where user_id = $1', [writer])).rows[0].n).toBe(1);
  });
});

describe('who may see and change a board', () => {
  test("another member gets 404 on read, edit, render and images; an agent token reads its owner's board and no one else's", async () => {
    const { id } = await board();
    expect((await one.GET(call(`/api/storyboards/${id}`, 'GET', undefined, otherCookie), ctx(id))).status).toBe(404);
    expect((await doPatch(id, { rev: 0, modelId: 'sb-clip' }, otherCookie)).status).toBe(404);
    expect((await doRender(id, { rev: 0, maxUsd: 10 }, otherCookie)).status).toBe(404);
    expect((await images.POST(call(`/api/storyboards/${id}/images`, 'POST', { rev: 0 }, otherCookie), ctx(id))).status).toBe(404);
    const theirs = await board({ owner: otherId });
    expect((await one.GET(call(`/api/storyboards/${theirs.id}`), ctx(theirs.id))).status).toBe(404);
    // Another workspace's board is not found either.
    await pool.query(`insert into workspaces (id, name) values ('ws-other', 'Other') on conflict do nothing`);
    await pool.query(`update storyboards set workspace_id = 'ws-other' where id = $1`, [theirs.id]);
    expect((await one.GET(call(`/api/storyboards/${theirs.id}`, 'GET', undefined, otherCookie), ctx(theirs.id))).status).toBe(404);
    const { id: tokenId, hash, token } = newPat();
    await pool.query(`insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash, expires_at) values ($1, $2, 'ws_vet', 'pat', 'test', $3, now() + interval '1 day')`, [tokenId, userId, hash]);
    const agentGet = (board: string) => one.GET(new Request(`http://localhost/api/storyboards/${board}`, { headers: { authorization: `Bearer ${token}` } }), ctx(board));
    expect((await agentGet(id)).status).toBe(200);
    expect((await agentGet((await board({ owner: otherId })).id)).status).toBe(404);
  });

  test('reads the board with its scene states, prices, redos left and today’s clips', async () => {
    const { id, keys } = await board();
    const view = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as Record<string, unknown> & { scenes: { key: string; redosLeft: number; imageJob: { status: string } }[] };
    expect(view).toMatchObject({ status: 'draft', display: 'draft', rev: 0, modelId: 'sb-clip', clipUsd: '0.1250', totalUsd: '0.3750', imageUsd: '0.0420', imagesLeft: 22, clipsToday: { used: 0, cap: 1000 } });
    expect(view.scenes.map((s) => [s.key, s.redosLeft, s.imageJob.status])).toEqual(keys.map((k) => [k, 3, 'succeeded']));
    expect((view.models as { id: string }[]).map((m) => m.id)).toEqual(['sb-cheap', 'sb-clip']); // the dear twin stands in only while the cheap row cannot serve
  });
});

describe('PATCH /api/storyboards/:id', () => {
  test('saves the edited scenes and model with a new rev, keeps a scene’s jobs and marks its changed image stale', async () => {
    const { id, keys } = await board();
    const before = (await boardOf(id)).scenes;
    const scenes = [
      { key: keys[0], vi: 'Opening', image: 'a new still prompt', motion: 'orbit' },
      { key: keys[1], vi: before[1].vi, image: before[1].image, motion: before[1].motion },
      { vi: 'New scene', image: 'a hand holds the product', motion: 'tilt up' },
    ];
    const res = await doPatch(id, { rev: 0, scenes, modelId: 'sb-cheap' });
    expect(res.status).toBe(200);
    const row = await boardOf(id);
    expect([row.rev, row.model_id, row.duration_s]).toEqual([1, 'sb-cheap', 5]);
    expect(row.scenes.map((s: { key: string; stale?: boolean; imageJobId?: string }) => [s.key === keys[0] || s.key === keys[1], !!s.stale, !!s.imageJobId])).toEqual([
      [true, true, true],
      [true, false, true],
      [false, false, false],
    ]);
  });

  test('a scene added by an edit gets the board’s cast line', async () => {
    const { id, keys } = await board();
    await pool.query(`update storyboards set scenes = (select jsonb_agg(e || '{"cast":"A teen boy; a skate park."}' order by o) from jsonb_array_elements(scenes) with ordinality t(e, o)) where id = $1`, [id]);
    const before = (await boardOf(id)).scenes;
    const scenes = [...keys.map((key, i) => ({ key, vi: before[i].vi, image: before[i].image, motion: before[i].motion })), { vi: 'New scene', image: 'a hand holds the product', motion: 'tilt up' }];
    expect((await doPatch(id, { rev: 0, scenes })).status).toBe(200);
    expect((await boardOf(id)).scenes.map((s: { cast?: string }) => s.cast)).toEqual(Array(4).fill('A teen boy; a skate park.'));
  });

  test('refuses a stale rev, an edit while writing, and 2 or 6 scenes', async () => {
    const { id } = await board({ rev: 2 });
    const stale = await doPatch(id, { rev: 1, modelId: 'sb-clip' });
    expect([stale.status, await errorOf(stale)]).toEqual([409, STALE]);
    const writing = await board({ status: 'writing' });
    expect((await doPatch(writing.id, { rev: 0, modelId: 'sb-clip' })).status).toBe(409);
    const scene = { vi: 'v', image: 'i', motion: 'm' };
    expect((await doPatch(id, { rev: 2, scenes: [scene, scene] })).status).toBe(400);
    expect((await doPatch(id, { rev: 2, scenes: Array(6).fill(scene) })).status).toBe(400);
    expect((await boardOf(id)).rev).toBe(2);
  });
});

describe('POST /api/storyboards/:id/images', () => {
  test('the first stills make scene 1 alone, then the rest with its still as their second image, as image jobs of the image batch with the cast and keep rule appended', async () => {
    const { id, imageBatch } = await board({ stills: false });
    const cast = 'A woman in her 20s with short black hair; a snowy street at dusk.';
    await pool.query(`update storyboards set scenes = (select jsonb_agg(e || jsonb_build_object('cast', $2::text) order by o) from jsonb_array_elements(scenes) with ordinality t(e, o)) where id = $1`, [id, cast]);
    const res = await doImages(id, { rev: 0 });
    expect(res.status).toBe(201);
    let jobs = await jobsOf(imageBatch);
    expect(jobs.map((j) => [j.feature, j.model, j.params.resolution])).toEqual([['image', 'sb-image', '1K']]);
    expect(await sent(jobs[0].id)).toEqual({ prompt: `the product on a table, take 1 ${cast} ${STORYBOARD_KEEP}`, input_asset_ids: ['prod'] });
    expect((await boardOf(id)).scenes.map((s: { waiting?: boolean }) => !!s.waiting)).toEqual([false, true, true]); // the page asks for them, after a reload too
    // The rest wait while scene 1's still is being made, then go with a copy of it after the product photo.
    const early = await doImages(id, { rev: 1 });
    expect([early.status, await errorOf(early)]).toEqual([409, 'Ảnh cảnh 1 đang được tạo. Các cảnh còn lại sẽ được tạo khi ảnh này xong.']);
    await pool.query(`update jobs set status = 'succeeded', output_asset_id = $2 where id = $1`, [jobs[0].id, (await still(userId, randomUUID(), '9:16')).assetId]);
    const before = await inputs();
    expect((await doImages(id, { rev: 1 })).status).toBe(201);
    jobs = await jobsOf(imageBatch);
    expect(jobs.map((j) => [j.feature, j.model, j.params.resolution])).toEqual(Array(3).fill(['image', 'sb-image', '1K']));
    expect(await inputs()).toBe(before + 1); // one copy for both scenes
    const [two, three] = [await sent(jobs[1].id), await sent(jobs[2].id)];
    expect(two.prompt).toBe(`the product on a table, take 2 ${cast} ${STORYBOARD_KEEP} ${STORYBOARD_ANCHOR}`);
    expect(two.input_asset_ids).toHaveLength(2);
    expect(two.input_asset_ids[0]).toBe('prod');
    expect(three.input_asset_ids).toEqual(two.input_asset_ids);
    expect((await boardOf(id)).scenes.map((s: { redos: number; waiting?: boolean }) => [s.redos, !!s.waiting])).toEqual(Array(3).fill([0, false]));
    expect((await ledgerOf(imageBatch)).map((c) => c.usd)).toEqual(['0.0420', '0.0420', '0.0420']);
  });

  test('a clip model marks noPeople only when BytePlus, which refuses a real person, serves it', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, usd_per_second, output_resolution, sources, enabled) values
         ('sb-sd-byteplus', 'byteplus', 'dreamina-seedance-2-0-260128', 'Seedance', 'video', '{video}', '{9:16}', '{5}', 9, 0.1512, '720p', '{}', true),
         ('sb-sd-fal', 'fal', 'bytedance/seedance-2.0/us/reference-to-video', 'Seedance fal', 'video', '{video}', '{9:16}', '{5}', 9, 0.3024, '720p', '{}', true)`,
    );
    try {
      const { models } = await clipModels(pool, '9:16', await falBalance());
      expect(['sb-sd-byteplus', 'sb-sd-fal', 'sb-clip'].map((id) => models.find((m) => m.id === id)?.noPeople)).toEqual([true, false, false]);
    } finally {
      await pool.query(`delete from model_configs where id in ('sb-sd-byteplus', 'sb-sd-fal')`);
    }
  });

  test('a clip on a model that bills its input images is priced with the still and, where the clip ends on the next one, that still too', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, usd_per_second, output_resolution, sources, enabled) values
         ('sb-grok', 'fal', 'xai/grok-imagine-video/reference-to-video', 'Grok', 'video', '{video}', '{9:16}', '{5}', 7, 0.07, '720p', '{}', true),
         ('sb-omni', 'fal', 'gemini-omni-1.2-flash', 'Omni', 'video', '{video}', '{9:16}', '{5}', 9, 0.0819, '720p', '{}', true)`,
    );
    try {
      const { models } = await clipModels(pool, '9:16', await falBalance());
      expect(['sb-grok', 'sb-omni'].map((id) => models.find((m) => m.id === id)?.estimateUsd)).toEqual(['0.3520', '0.4129']); // 0.35 + 0.002; 0.4095 + 2 x 0.00168
    } finally {
      await pool.query(`delete from model_configs where id in ('sb-grok', 'sb-omni')`);
    }
  });

  test('a still sent with scene 1’s still is priced with its second input on a model that charges per input', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, image_prices, sources, enabled) values
         ('sb-seed', 'fal', 'bytedance/seedream/v5.5/edit', 'Seed', 'image', '{image}', '{9:16}', '{}', 10, '{"1K": "0.0300"}', '{}', true),
         ('sb-flat', 'fal', 'x-flat', 'Flat', 'image', '{image}', '{9:16}', '{}', 2, '{"1K": "0.0340"}', '{}', true)`,
    );
    try {
      expect(await sceneImageModel(pool, '9:16', await falBalance())).toMatchObject({ id: 'sb-seed', estimateUsd: '0.0300', anchoredUsd: '0.0420', maxImages: 10 });
      // fal credit for a one-input still but not an anchored one moves the board to a row that can make every scene.
      const open = (await pool.query(`select coalesce(sum(c.usd), 0)::float as usd from cost_entries c join jobs j on j.id = c.job_id where c.kind = 'estimate' and j.provider = 'fal' and not j.is_mock and j.status in ('queued', 'submitting', 'running')`)).rows[0].usd as number;
      const low = { ...(await falBalance()), ok: true, currency: 'USD', balance: open + 0.035 } as Awaited<ReturnType<typeof falBalance>>; // 0.035 left after the jobs still running
      expect(await sceneImageModel(pool, '9:16', low)).toMatchObject({ id: 'sb-flat', anchoredUsd: '0.0340' });
      const { id } = await board();
      expect(await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()).toMatchObject({ imageUsd: '0.0300', imageAnchoredUsd: '0.0420' });
      await pool.query(`update model_configs set max_images = 1 where id = 'sb-seed'`);
      expect(await sceneImageModel(pool, '9:16', await falBalance())).toMatchObject({ anchoredUsd: '0.0300' });
    } finally {
      await pool.query(`update model_configs set enabled = false where id in ('sb-seed', 'sb-flat')`);
    }
  });

  test('scenes 2..N are refused while scene 1’s still is being made, or failed or is gone with a redo left; with no redo left they go without the anchor', async () => {
    const FIRST_BROKEN = 'Ảnh cảnh 1 bị lỗi hoặc đã bị xoá. Hãy tạo lại ảnh cảnh 1 trước, các cảnh còn lại sẽ theo ảnh đó.';
    const { id, imageBatch, keys } = await board();
    const firstJob = (await boardOf(id)).scenes[0].imageJobId as string;
    await pool.query(`update jobs set status = 'running' where id = $1`, [firstJob]);
    const redo = await doImages(id, { rev: 0, scene: keys[1] });
    expect([redo.status, await errorOf(redo)]).toEqual([409, 'Ảnh cảnh 1 đang được tạo. Hãy đợi xong rồi tạo lại ảnh cảnh này, để giữ cùng người và bối cảnh.']);
    await pool.query(`update jobs set status = 'succeeded' where id = $1`, [firstJob]);
    await patchScene(pool, id, keys[0]!, { submitting: new Date().toISOString() });
    expect((await doImages(id, { rev: 0, scene: keys[1] })).status).toBe(409);
    await patchScene(pool, id, keys[0]!, {}, ['submitting']);

    // Make-all for a scene added later, and a redo, after scene 1's still failed or was deleted.
    await pool.query(`update storyboards set scenes = scenes || '[{"key":"k-new","vi":"New","image":"the product in a hand","motion":"tilt up","redos":0}]' where id = $1`, [id]);
    await pool.query(`update jobs set status = 'failed' where id = $1`, [firstJob]);
    for (const res of [await doImages(id, { rev: 0 }), await doImages(id, { rev: 0, scene: keys[2] })]) expect([res.status, await errorOf(res)]).toEqual([409, FIRST_BROKEN]);
    await pool.query(`update jobs set status = 'succeeded', deleted_at = now() where id = $1`, [firstJob]);
    const gone = await doImages(id, { rev: 0 });
    expect([gone.status, await errorOf(gone)]).toEqual([409, FIRST_BROKEN]);
    expect(await jobsOf(imageBatch)).toHaveLength(3);

    await pool.query(`update storyboards set scenes = jsonb_set(scenes, '{0,redos}', '3') where id = $1`, [id]);
    expect((await doImages(id, { rev: 0 })).status).toBe(201);
    expect(await sent((await jobsOf(imageBatch))[3].id)).toEqual({ prompt: `the product in a hand ${STORYBOARD_KEEP}`, input_asset_ids: ['prod'] });
  });

  test('a first pass the batch limit refuses marks no scene waiting and keeps the rev', async () => {
    const { id, imageBatch } = await board({ stills: false });
    for (let i = 0; i < 25; i++) await still(userId, imageBatch, '9:16');
    const res = await doImages(id, { rev: 0 });
    expect([res.status, await errorOf(res)]).toEqual([409, IMAGES_FULL]);
    const row = await boardOf(id);
    expect([row.rev, row.scenes.some((s: { waiting?: boolean }) => s.waiting)]).toEqual([0, false]);
  });

  test('a scene 1 still that cannot be copied refuses the anchored redo in Vietnamese and makes nothing', async () => {
    const { id, imageBatch, keys } = await board();
    await pool.query(`update assets set deleted_at = now() where id = (select output_asset_id from jobs where id = $1)`, [(await boardOf(id)).scenes[0].imageJobId]);
    const res = await doImages(id, { rev: 0, scene: keys[1] });
    expect([res.status, await errorOf(res)]).toEqual([404, 'Không lấy được ảnh cảnh 1 làm mẫu. Hãy tạo lại ảnh cảnh 1 rồi thử lại.']);
    expect(await jobsOf(imageBatch)).toHaveLength(3);
    expect((await boardOf(id)).scenes[1].redos).toBe(0);
  });

  test('a redo of scene 1 makes its still alone without the anchor; a redo of a later scene takes scene 1’s still, unless the image model takes one image', async () => {
    const { id, imageBatch, keys } = await board();
    expect((await doImages(id, { rev: 0, scene: keys[0] })).status).toBe(201);
    let jobs = await jobsOf(imageBatch);
    expect(jobs).toHaveLength(4); // 3 first stills + the redo, no other scene redone
    expect(await sent(jobs[3].id)).toEqual({ prompt: `the product on a table, take 1 ${STORYBOARD_KEEP}`, input_asset_ids: ['prod'] });

    const other = await board();
    expect((await doImages(other.id, { rev: 0, scene: other.keys[1] })).status).toBe(201);
    jobs = await jobsOf(other.imageBatch);
    const redo = await sent(jobs[3].id);
    expect(redo.prompt).toBe(`the product on a table, take 2 ${STORYBOARD_KEEP} ${STORYBOARD_ANCHOR}`);
    expect([redo.input_asset_ids.length, redo.input_asset_ids[0]]).toEqual([2, 'prod']);
    await pool.query(`update model_configs set max_images = 1 where id = 'sb-image'`);
    try {
      expect((await doImages(other.id, { rev: 1, scene: other.keys[2] })).status).toBe(201);
    } finally {
      await pool.query(`update model_configs set max_images = 2 where id = 'sb-image'`);
    }
    expect(await sent((await jobsOf(other.imageBatch))[4].id)).toEqual({ prompt: `the product on a table, take 3 ${STORYBOARD_KEEP}`, input_asset_ids: ['prod'] });
  });

  test('two redos of one scene at once make one job and count one redo; the 4th redo is refused', async () => {
    const { id, imageBatch, keys } = await board();
    const [a, b] = await Promise.all([doImages(id, { rev: 0, scene: keys[0] }), doImages(id, { rev: 0, scene: keys[0] })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await jobsOf(imageBatch)).toHaveLength(4); // 3 first stills + 1 redo
    expect((await boardOf(id)).scenes[0].redos).toBe(1);
    for (const rev of [1, 2]) {
      await pool.query(`update jobs set status = 'succeeded' where params->>'batch' = $1`, [imageBatch]);
      expect((await doImages(id, { rev, scene: keys[0] })).status).toBe(201);
    }
    await pool.query(`update jobs set status = 'succeeded' where params->>'batch' = $1`, [imageBatch]);
    const fourth = await doImages(id, { rev: 3, scene: keys[0] });
    expect([fourth.status, await errorOf(fourth)]).toEqual([409, 'Cảnh 1 đã hết 3 lần tạo lại ảnh.']);
    expect(await jobsOf(imageBatch)).toHaveLength(6);
  });

  test('the 26th image job of a board is refused with the limit text and makes nothing', async () => {
    const { id, imageBatch, keys } = await board();
    for (let i = 0; i < 22; i++) await still(userId, imageBatch, '9:16'); // 25 in the batch
    const res = await doImages(id, { rev: 0, scene: keys[1] });
    expect([res.status, await errorOf(res)]).toEqual([409, IMAGES_FULL]);
    expect(await jobsOf(imageBatch)).toHaveLength(25);
  });
});

describe('POST /api/storyboards/:id/render', () => {
  test('makes one clip job per scene in the clip batch, with estimates that sum to the total shown', async () => {
    const { id } = await board();
    const res = await doRender(id, { rev: 0, maxUsd: 0.375 });
    expect(res.status).toBe(201);
    const jobs = await jobsOf(id);
    expect(jobs.map((j) => [j.feature, j.model, j.params.batch, j.params.endAssetId])).toEqual(Array(3).fill(['video', 'sb-clip', id, undefined])); // takes no end frame: crossfades as before
    expect((await ledgerOf(id)).map((c) => [c.kind, c.usd])).toEqual(Array(3).fill(['estimate', '0.1250']));
    const row = await boardOf(id);
    expect([row.status, row.rev, row.scenes.every((s: { clipJobId?: string }) => jobs.some((j) => j.id === s.clipJobId))]).toEqual(['rendering', 2, true]);
    // Each clip animates a new input copy of its scene's still.
    const inputs = (await pool.query(`select a.kind from jobs j join assets a on a.id = j.input_asset_ids[1] where j.params->>'batch' = $1`, [id])).rows;
    expect(inputs.map((r) => r.kind)).toEqual(['input', 'input', 'input']);
  });

  test('two renders of one board at once make its clips once; the second is 409', async () => {
    const { id } = await board({ scenes: 4 });
    const answers = await Promise.all([doRender(id, { rev: 0, maxUsd: 1 }), doRender(id, { rev: 0, maxUsd: 1 })]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await jobsOf(id)).toHaveLength(4);
  });

  test('refuses a deleted scene still, a total over maxUsd, and too few daily clips or the monthly cap, making no job and booking nothing', async () => {
    const gone = await board();
    const scene = (await boardOf(gone.id)).scenes[1];
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [scene.imageJobId]);
    const deleted = await doRender(gone.id, { rev: 0, maxUsd: 1 });
    expect([deleted.status, await errorOf(deleted)]).toEqual([409, 'Ảnh cảnh 2 đã bị xoá, hãy tạo lại ảnh']);
    expect([(await boardOf(gone.id)).status, (await boardOf(gone.id)).rev]).toEqual(['draft', 1]);

    const { id } = await board();
    const dear = await doRender(id, { rev: 0, maxUsd: 0.3 });
    expect([dear.status, await dear.clone().json()]).toEqual([409, { error: 'Giá đã thay đổi: video này bây giờ khoảng $0.38. Hãy kiểm tra lại giá.', estimateUsd: '0.3750' }]);

    await pool.query('update settings set member_daily_clip_cap = 2 where id = 1');
    try {
      const short = await doRender(id, { rev: 1, maxUsd: 1 });
      expect([short.status, await short.clone().json()]).toEqual([429, { error: 'Không đủ lượt clip hôm nay cho 3 cảnh: đã dùng 0/2 lượt hôm nay.', clipsToday: { used: 0, cap: 2 } }]);
    } finally {
      await pool.query('update settings set member_daily_clip_cap = 1000 where id = 1');
    }
    await pool.query('update settings set monthly_cap_usd = 0.1 where id = 1');
    try {
      const month = await doRender(id, { rev: 2, maxUsd: 1 });
      expect([month.status, await month.clone().json()]).toEqual([429, { error: CAP_MESSAGES.monthly_usd, clipsToday: { used: 0, cap: 1000 } }]);
    } finally {
      await pool.query('update settings set monthly_cap_usd = 1000 where id = 1');
    }
    expect(await jobsOf(id)).toEqual([]);
    expect(await jobsOf(gone.id)).toEqual([]);
    expect(await ledgerOf(id)).toEqual([]);
    expect((await boardOf(id)).status).toBe('draft');
  });

  test('a board on a model that was turned off renders on its enabled twin, at the twin’s nearest length', async () => {
    const { id } = await board({ model: 'sb-cheap' });
    await pool.query(`update model_configs set enabled = false where id = 'sb-cheap'`);
    try {
      const res = await doRender(id, { rev: 0, maxUsd: 1 });
      expect(res.status).toBe(201);
      expect((await pool.query(`select model, duration_s from jobs where params->>'batch' = $1`, [id])).rows).toEqual(Array(3).fill({ model: 'sb-dear', duration_s: 6 }));
      expect([(await boardOf(id)).model_id, (await boardOf(id)).duration_s]).toEqual(['sb-dear', 6]);
    } finally {
      await pool.query(`update model_configs set enabled = true where id = 'sb-cheap'`);
    }
  });

  test('on a model that starts on the still and takes an end frame each clip but the last ends on the copy the next clip starts from; a retry keeps it, a fresh clip ends on a new copy of the next still', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values
         ('sb-end', 'fal', 'fal-ai/bytedance/seedance/v1.5/pro/image-to-video', 'Ends', '{9:16}', '{5}', 1, '720p', 0.05, '{}', true),
         ('sb-ref', 'fal', 'minimax/h3-max/reference-to-video', 'Ref', '{9:16}', '{5}', 1, '720p', 0.05, '{}', true)
       on conflict (id) do update set enabled = true`,
    );
    try {
      const { id, keys } = await board({ model: 'sb-end' });
      expect((await doRender(id, { rev: 0, maxUsd: 10 })).status).toBe(201);
      const jobs = await jobsOf(id);
      const starts = await Promise.all(jobs.map(async (j) => (await sent(j.id)).input_asset_ids[0]));
      expect(jobs.map((j) => j.params.endAssetId ?? null)).toEqual([starts[1], starts[2], null]);

      await pool.query(`update jobs set status = 'failed' where id = $1`, [jobs[1].id]);
      expect((await doClip(id, keys[1]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
      const retry = (await jobsOf(id)).at(-1)!;
      expect([retry.retry_of, retry.params.endAssetId]).toEqual([jobs[1].id, starts[2]]);

      await pool.query(`update jobs set status = 'failed', deleted_at = now() where id = $1`, [jobs[0].id]); // deleted: a fresh clip, not a retry
      expect((await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
      const fresh = (await jobsOf(id)).at(-1)!;
      const end = (await pool.query(`select owner_id, kind, mime from assets where id = $1`, [fresh.params.endAssetId])).rows[0];
      expect([fresh.retry_of, end, fresh.params.endAssetId === starts[1]]).toEqual([null, { owner_id: userId, kind: 'input', mime: 'image/png' }, false]);

      // A reference model takes an end frame but not its still as the first frame: its clips keep the crossfade.
      const ref = await board({ model: 'sb-ref' });
      expect((await doRender(ref.id, { rev: 0, maxUsd: 10 })).status).toBe(201);
      expect((await jobsOf(ref.id)).map((j) => [j.model, j.params.endAssetId])).toEqual(Array(3).fill(['sb-ref', undefined]));
    } finally {
      await pool.query(`update model_configs set enabled = false where id in ('sb-end', 'sb-ref')`);
    }
  });
});

describe('POST /api/storyboards/:id/seamless', () => {
  beforeAll(async () => {
    // The seamless video's row as migration 0136 seeds it (that seed is off here with every other video row): it lists only 'storyboard'.
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, max_prompt_chars, output_resolution, usd_per_second, sources, enabled) values
         ('sb-seamless', 'fal', 'kling/v4/image-to-video', 'Seamless', 'video', '{storyboard}', '{9:16,1:1,16:9}', '{9,12,15}', 5, 5000, '720p', 0.157, '{}', true)`,
    );
  });

  test('makes one job of 3 s a scene from copies of every still, its estimate the price shown, and keeps it on the board', async () => {
    for (const [n, usd] of [[3, '1.4130'], [4, '1.8840'], [5, '2.3550']] as const) {
      const { id } = await board({ scenes: n });
      const view = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { seamlessUsd: string };
      expect(view.seamlessUsd).toBe(usd); // 0.157 x 3 x n
      const res = await doSeamless(id, { rev: 0, maxUsd: Number(usd) });
      expect(res.status).toBe(201);
      const jobs = await jobsOf(id);
      expect(jobs.map((j) => [j.feature, j.model, j.params.batch])).toEqual([['video', 'sb-seamless', id]]);
      expect((await ledgerOf(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', usd]]);
      const job = (await pool.query('select duration_s, prompt, input_asset_ids from jobs where id = $1', [jobs[0].id])).rows[0];
      expect([job.duration_s, job.prompt]).toEqual([3 * n, Array.from({ length: n }, (_, i) => `slow push-in ${i + 1}`).join('\n')]);
      expect((await pool.query(`select kind from assets where id = any($1::text[])`, [job.input_asset_ids])).rows.map((r) => r.kind)).toEqual(Array(n).fill('input'));
      const row = (await pool.query('select status, seamless_job_id, scenes from storyboards where id = $1', [id])).rows[0];
      expect([row.status, row.seamless_job_id, row.scenes.some((s: { clipJobId?: string }) => s.clipJobId)]).toEqual(['rendering', jobs[0].id, false]);
      const shown = (await res.json()) as { display: string; seamlessJob: { id: string }; clipsToday: { used: number } };
      expect([shown.display, shown.seamlessJob.id]).toEqual(['rendering', jobs[0].id]);
      // The one job takes a daily clip per scene.
      expect(shown.clipsToday.used).toBe(n);
      await pool.query(`update jobs set created_at = created_at - interval '2 days' where feature = 'video'`);
    }
  });

  test('two at once make one job; another member gets 404; a scene of it cannot be retried', async () => {
    const { id, keys } = await board();
    expect((await doSeamless(id, { rev: 0, maxUsd: 2 }, otherCookie)).status).toBe(404);
    const answers = await Promise.all([doSeamless(id, { rev: 0, maxUsd: 2 }), doSeamless(id, { rev: 0, maxUsd: 2 })]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await jobsOf(id)).toHaveLength(1);
    const retry = await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev });
    expect([retry.status, await errorOf(retry)]).toEqual([409, 'Video liền mạch không làm lại từng cảnh được.']);
    expect(await jobsOf(id)).toHaveLength(1);
  });

  test('refuses a missing still, a price over maxUsd, too few daily clips for every scene, the monthly cap and a model turned off, making no job and booking nothing', async () => {
    const bare = await board({ stills: false });
    const missing = await doSeamless(bare.id, { rev: 0, maxUsd: 2 });
    expect([missing.status, await errorOf(missing)]).toEqual([409, 'Cảnh 1 chưa có ảnh. Hãy tạo ảnh cho mọi cảnh trước.']);
    expect([(await boardOf(bare.id)).status, (await boardOf(bare.id)).rev, (await boardOf(bare.id)).rendered_at]).toEqual(['draft', 1, null]);

    const { id } = await board();
    const dear = await doSeamless(id, { rev: 0, maxUsd: 1.4 });
    expect([dear.status, await dear.clone().json()]).toEqual([409, { error: 'Giá đã thay đổi: video này bây giờ khoảng $1.41. Hãy kiểm tra lại giá.', estimateUsd: '1.4130' }]);
    await pool.query('update settings set member_daily_clip_cap = 2 where id = 1');
    try {
      const short = await doSeamless(id, { rev: 1, maxUsd: 2 });
      expect([short.status, await short.clone().json()]).toEqual([429, { error: 'Không đủ lượt clip hôm nay cho 3 cảnh: đã dùng 0/2 lượt hôm nay.', clipsToday: { used: 0, cap: 2 } }]);
    } finally {
      await pool.query('update settings set member_daily_clip_cap = 1000 where id = 1');
    }
    await pool.query('update settings set monthly_cap_usd = 1 where id = 1');
    try {
      const month = await doSeamless(id, { rev: 2, maxUsd: 2 });
      expect([month.status, await month.clone().json()]).toEqual([429, { error: CAP_MESSAGES.monthly_usd, clipsToday: { used: 0, cap: 1000 } }]);
    } finally {
      await pool.query('update settings set monthly_cap_usd = 1000 where id = 1');
    }
    await pool.query(`update model_configs set enabled = false where id = 'sb-seamless'`);
    try {
      const off = await doSeamless(id, { rev: 3, maxUsd: 2 });
      expect([off.status, await errorOf(off)]).toEqual([409, 'Mô hình đang tắt.']);
      expect(((await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { seamlessUsd: string | null }).seamlessUsd).toBeNull();
    } finally {
      await pool.query(`update model_configs set enabled = true where id = 'sb-seamless'`);
    }
    expect(await jobsOf(id)).toEqual([]);
    expect(await jobsOf(bare.id)).toEqual([]);
    expect(await ledgerOf(id)).toEqual([]);
    expect((await boardOf(id)).status).toBe('draft');
  });

  test('two 5-scene videos at once with 6 clips left make one job: the jobs API counts the 5 under the lock it inserts with', async () => {
    const a = await board({ scenes: 5 });
    const b = await board({ scenes: 5 });
    await pool.query('update settings set member_daily_clip_cap = 6 where id = 1');
    try {
      const answers = await Promise.all([doSeamless(a.id, { rev: 0, maxUsd: 3 }), doSeamless(b.id, { rev: 0, maxUsd: 3 })]);
      expect(answers.map((r) => r.status).sort()).toEqual([201, 429]);
      expect([...(await jobsOf(a.id)), ...(await jobsOf(b.id))]).toHaveLength(1);
      expect([(await boardOf(a.id)).status, (await boardOf(b.id)).status].sort()).toEqual(['draft', 'rendering']);
    } finally {
      await pool.query('update settings set member_daily_clip_cap = 1000 where id = 1');
    }
  });

  test('a History retry or rerun of a seamless video is refused: only the board’s button makes it the board’s video', async () => {
    const { id } = await board({ scenes: 4 });
    expect((await doSeamless(id, { rev: 0, maxUsd: 2 })).status).toBe(201);
    const [job] = await jobsOf(id);
    await pool.query(`update jobs set status = 'failed', error = 'fal: boom', finished_at = now() where id = $1`, [job.id]);
    const text = 'Video liền mạch không thử lại hay chạy lại được ở đây. Hãy mở kịch bản và bấm Làm video liền mạch.';
    const retry = await jobsRoute.POST(call('/api/jobs', 'POST', { retryOf: job.id }));
    expect([retry.status, await errorOf(retry)]).toEqual([409, text]);
    // A rerun is of a succeeded job.
    await pool.query(`update jobs set status = 'succeeded', error = null where id = $1`, [job.id]);
    const rerun = await jobsRoute.POST(call('/api/jobs', 'POST', { rerunOf: job.id, maxUsd: 2 }));
    expect([rerun.status, await errorOf(rerun)]).toEqual([409, text]);
    expect(await jobsOf(id)).toHaveLength(1);
  });

  test('the jobs list marks a seamless video and gives its board id as the batch, so History can link to the board', async () => {
    const { id } = await board({ scenes: 3 });
    expect((await doSeamless(id, { rev: 0, maxUsd: 2 })).status).toBe(201);
    const listed = (await (await jobsRoute.GET(call('/api/jobs?mine'))).json()) as { jobs: { id: string; batch: string | null; seamless: boolean }[] };
    const [job] = await jobsOf(id);
    expect(listed.jobs.find((j) => j.id === job.id)).toMatchObject({ batch: id, seamless: true });
  });

  test('while the claim is still making the job, a scene retry from another tab is refused and the board never reads as partial', async () => {
    const { id, keys } = await board();
    // The state the claim leaves until the job's id is stored: rendering, no job yet, every scene marked as being submitted.
    await pool.query(
      `update storyboards set status = 'rendering', rev = rev + 1, rendered_at = now(), scenes = (select jsonb_agg(e || jsonb_build_object('submitting', now()::text)) from jsonb_array_elements(scenes) e) where id = $1`,
      [id],
    );
    const retry = await doClip(id, keys[0]!, { rev: 1 });
    expect([retry.status, await errorOf(retry)]).toEqual([409, 'Clip cảnh 1 đang được gửi đi. Hãy đợi một chút.']);
    expect(await jobsOf(id)).toEqual([]);
    expect(((await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { display: string }).display).toBe('rendering');
  });

  test('the marks go when the job is stored, and when a refusal puts the board back', async () => {
    const ok = await board();
    expect((await doSeamless(ok.id, { rev: 0, maxUsd: 2 })).status).toBe(201);
    expect((await boardOf(ok.id)).scenes.some((s: { submitting?: string }) => s.submitting)).toBe(false);
    const dear = await board();
    expect((await doSeamless(dear.id, { rev: 0, maxUsd: 1 })).status).toBe(409);
    expect((await boardOf(dear.id)).scenes.some((s: { submitting?: string }) => s.submitting)).toBe(false);
  });

  test('the row is no pick of its own: the jobs API refuses it outside a board’s batch, and the clip models never list it', async () => {
    const { id } = await board();
    expect(((await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { models: { id: string }[] }).models.map((m) => m.id)).not.toContain('sb-seamless');
    const direct = await jobsRoute.POST(call('/api/jobs', 'POST', { feature: 'video', modelId: 'sb-seamless', prompt: 'a\nb\nc', ratio: '9:16', durationSec: 9, assetIds: ['prod'] }));
    expect([direct.status, await errorOf(direct)]).toEqual([400, 'the model does not offer this feature']);
  });
});

describe('POST /api/storyboards/:id/scenes/:key/clip', () => {
  test('two retries of one failed scene at once make one new job, its one retry; the board shows partial until then', async () => {
    const { id, keys, clips } = await rendered(['succeeded', 'failed', 'running']);
    const view = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { display: string; rev: number };
    expect(view.display).toBe('partial');
    const [a, b] = await Promise.all([doClip(id, keys[1]!, { rev: view.rev }), doClip(id, keys[1]!, { rev: view.rev })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(4);
    expect(jobs.at(-1)!.retry_of).toBe(clips[1]);
    expect((await boardOf(id)).scenes[1].clipJobId).toBe(jobs.at(-1)!.id);
  });

  test('refuses a retry of a scene whose clip is running or succeeded, making nothing', async () => {
    const { id, keys } = await rendered(['succeeded', 'running', 'queued']);
    const rev = (await boardOf(id)).rev;
    const done = await doClip(id, keys[0]!, { rev });
    expect([done.status, await errorOf(done)]).toEqual([409, 'Clip cảnh 1 đã xong, không cần thử lại.']);
    expect((await doClip(id, keys[1]!, { rev })).status).toBe(409);
    expect(await jobsOf(id)).toHaveLength(3);
  });

  test('a retry of a clip that is already a retry makes a fresh clip of the scene’s still', async () => {
    const { id, keys, clips } = await rendered(['succeeded', 'failed', 'succeeded']);
    expect((await doClip(id, keys[1]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
    const retry = (await jobsOf(id)).at(-1)!;
    await pool.query(`update jobs set status = 'failed' where id = $1`, [retry.id]);
    expect((await doClip(id, keys[1]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
    const fresh = (await jobsOf(id)).at(-1)!;
    expect([fresh.retry_of, fresh.model, fresh.params.batch, fresh.id === clips[1]]).toEqual([null, 'sb-clip', id, false]);
  });

  test('a retry on another model makes a fresh clip on it at the price shown, keeping the board’s own model; on the same model it stays the one retry', async () => {
    const { id, keys, clips } = await rendered(['failed', 'failed', 'succeeded']);
    const rev = (await boardOf(id)).rev;
    const dearer = await doClip(id, keys[1]!, { rev, modelId: 'sb-cheap', maxUsd: 0.05 });
    expect([dearer.status, (await dearer.json()).estimateUsd]).toEqual([409, '0.1000']);
    const off = await doClip(id, keys[1]!, { rev, modelId: 'no-such-model', maxUsd: 1 });
    expect([off.status, await errorOf(off)]).toEqual([409, 'Mô hình đang tắt.']);
    for (const bad of [{ modelId: 5 }, { maxUsd: '1' }, { maxUsd: -1 }]) expect((await doClip(id, keys[1]!, { rev, ...bad })).status).toBe(400);
    expect([(await boardOf(id)).rev, (await jobsOf(id)).length]).toEqual([rev, 3]); // a refusal claims nothing

    expect((await doClip(id, keys[1]!, { rev, modelId: 'sb-cheap', maxUsd: 0.1 })).status).toBe(201);
    const moved = (await jobsOf(id)).at(-1)!;
    expect([moved.retry_of, moved.model, moved.params.batch]).toEqual([null, 'sb-cheap', id]);
    const b = await boardOf(id);
    expect([b.model_id, b.scenes[1].clipJobId, b.scenes[1].pastJobIds]).toEqual(['sb-clip', moved.id, [clips[1]]]);
    // It fails there too: the next retry on that model is that clip's own one retry.
    await pool.query(`update jobs set status = 'failed' where id = $1`, [moved.id]);
    expect((await doClip(id, keys[1]!, { rev: b.rev, modelId: 'sb-cheap', maxUsd: 0.1 })).status).toBe(201);
    expect((await jobsOf(id)).at(-1)).toMatchObject({ retry_of: moved.id, model: 'sb-cheap' });

    expect((await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev, modelId: 'sb-clip', maxUsd: 0.1 })).status).toBe(409); // the same model is held to the price too
    expect((await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev, modelId: 'sb-clip', maxUsd: 0.125 })).status).toBe(201);
    expect((await jobsOf(id)).at(-1)).toMatchObject({ retry_of: clips[0], model: 'sb-clip' });

    // Both of scene 2's clips on Cheap failed: with no model named, the next one stays on it, not on the board's.
    await pool.query(`update jobs set status = 'failed' where retry_of = $1`, [moved.id]);
    expect((await doClip(id, keys[1]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
    expect((await jobsOf(id)).at(-1)).toMatchObject({ retry_of: null, model: 'sb-cheap' });
  });

  test('a member’s clip whose price rises after its scene was claimed is refused by its job, with nothing reserved', async () => {
    const { id, keys } = await rendered(['failed', 'succeeded', 'succeeded']);
    // The price rises in the claim's own transaction, so it is the one the job reads.
    await pool.query(`create or replace function sb_raise_price() returns trigger language plpgsql as $$ begin update model_configs set usd_per_second = 0.05 where id = 'sb-clip'; return new; end $$`);
    await pool.query('create trigger sb_raise_price after update of rev on storyboards for each row execute function sb_raise_price()');
    try {
      const res = await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev, modelId: 'sb-clip', maxUsd: 0.125 });
      expect([res.status, (await res.json()).estimateUsd]).toEqual([409, '0.2500']);
      expect((await jobsOf(id)).length).toBe(3);
      expect((await boardOf(id)).scenes[0].submitting).toBeFalsy(); // free to send again
    } finally {
      await pool.query('drop trigger sb_raise_price on storyboards');
      await pool.query('drop function sb_raise_price()');
      await pool.query(`update model_configs set usd_per_second = 0.025 where id = 'sb-clip'`);
    }
  });

  test('the board names a failed clip’s model by the row offered of its pair', async () => {
    const { id } = await rendered(['failed', 'succeeded', 'succeeded']);
    await pool.query(`update jobs set model = 'sb-dear' where id = (select id from jobs where params->>'batch' = $1 and status = 'failed')`, [id]);
    const view = await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json();
    expect([view.scenes[0].clipJob.modelId, view.scenes[1].clipJob.modelId]).toEqual(['sb-cheap', 'sb-clip']);
    expect(view.scenes[0].clipJob.modelResolution).toBe('720p');
  });
});

describe('the rest of a board’s life', () => {
  test('Ghép lại is refused with the reason while a clip is deleted, and sends the join once every clip is there', async () => {
    const { id } = await rendered(['succeeded', 'succeeded', 'succeeded']);
    const outputs = [];
    for (const j of await jobsOf(id)) {
      const { assetId } = await still(userId, randomUUID(), '9:16');
      await pool.query(`update jobs set output_asset_id = $2 where id = $1`, [j.id, assetId]);
      outputs.push(j.id);
    }
    await pool.query(`update storyboards set status = 'failed', error = 'the clips could not be joined' where id = $1`, [id]);
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [outputs[2]]);
    const blocked = await join.POST(call(`/api/storyboards/${id}/join`, 'POST', {}), ctx(id));
    expect([blocked.status, await errorOf(blocked)]).toEqual([409, 'Clip cảnh 3 đã bị xoá: thử lại cảnh này']);
    await pool.query(`update jobs set deleted_at = null where id = $1`, [outputs[2]]);
    const res = await join.POST(call(`/api/storyboards/${id}/join`, 'POST', {}), ctx(id));
    expect(res.status).toBe(200);
    expect((await boardOf(id)).status).toBe('joining');
    expect((await pool.query(`select data from pgboss.job where name = 'storyboard'`)).rows.map((r) => r.data)).toContainEqual({ id, step: 'join' });
  });

  test('rewrites one scene of a draft on the worker, counting toward the day’s writes', async () => {
    const { id, keys } = await board();
    const res = await rewrite.POST(call(`/api/storyboards/${id}/rewrite`, 'POST', { rev: 0, scene: keys[2] }), ctx(id));
    expect(res.status).toBe(200);
    expect((await pool.query('select status, writing_scene from storyboards where id = $1', [id])).rows[0]).toEqual({ status: 'writing', writing_scene: keys[2] });
    expect((await rewrite.POST(call(`/api/storyboards/${id}/rewrite`, 'POST', { rev: 1, scene: keys[2] }), ctx(id))).status).toBe(409); // still writing
  });

  test('a board deleted by its owner is gone from the list and its reads', async () => {
    const { id } = await board();
    expect((await one.DELETE(call(`/api/storyboards/${id}`, 'DELETE', undefined, otherCookie), ctx(id))).status).toBe(404);
    expect((await one.DELETE(call(`/api/storyboards/${id}`, 'DELETE'), ctx(id))).status).toBe(200);
    expect((await one.GET(call(`/api/storyboards/${id}`), ctx(id))).status).toBe(404);
  });

  test('the whole path on the API: draft, stills, render, one failed clip retried, then every clip done and ready to join', async () => {
    const { id } = await board({ stills: false });
    // Scene 1's still first, then the rest.
    for (const rev of [0, 1]) {
      expect((await doImages(id, { rev })).status).toBe(201);
      for (const s of (await boardOf(id)).scenes as { imageJobId?: string }[]) {
        const { assetId } = await still(userId, randomUUID(), '9:16');
        if (s.imageJobId) await pool.query(`update jobs set status = 'succeeded', output_asset_id = $2 where id = $1 and status <> 'succeeded'`, [s.imageJobId, assetId]);
      }
    }
    const view = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { totalUsd: string; rev: number };
    expect((await doRender(id, { rev: view.rev, maxUsd: Number(view.totalUsd) })).status).toBe(201);
    const [c1, c2, c3] = (await jobsOf(id)).map((j) => j.id as string);
    await pool.query(`update jobs set status = 'succeeded' where id = any($1)`, [[c1, c3]]);
    await pool.query(`update jobs set status = 'failed' where id = $1`, [c2]);
    const keys = (await boardOf(id)).scenes.map((s: { key: string }) => s.key);
    expect((await doClip(id, keys[1], { rev: (await boardOf(id)).rev })).status).toBe(201);
    await pool.query(`update jobs set status = 'succeeded' where retry_of = $1`, [c2]);
    const done = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { display: string; scenes: { clipJob: { status: string } }[] };
    expect([done.display, done.scenes.map((s) => s.clipJob.status)]).toEqual(['rendering', ['succeeded', 'succeeded', 'succeeded']]);
  });
});

describe('review fixes: a made job always keeps its scene, and a scene being submitted waits', () => {
  test('a render whose copy throws on scene 2 keeps scene 1’s clip on its scene and clears every mark', async () => {
    const { id } = await board();
    const second = (await boardOf(id)).scenes[1].imageJobId as string;
    const asset = (await pool.query('select output_asset_id from jobs where id = $1', [second])).rows[0].output_asset_id as string;
    await deleteObject(`assets/${asset}`); // the copy of scene 2's still cannot read it
    await expect(doRender(id, { rev: 0, maxUsd: 1 })).rejects.toThrow();
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(1);
    const row = await boardOf(id);
    expect([row.status, row.scenes[0].clipJobId, row.scenes.some((x: { submitting?: string }) => x.submitting)]).toEqual(['rendering', jobs[0].id, false]);
  });

  test('a retry of a scene a render or another retry is still submitting is 409 and makes nothing; a lapsed mark does not hold it', async () => {
    const { id, keys } = await rendered(['succeeded', 'failed', 'succeeded']);
    expect((await boardOf(id)).scenes.some((x: { submitting?: string }) => x.submitting)).toBe(false); // the render cleared its marks
    await patchScene(pool, id, keys[1]!, { submitting: new Date().toISOString() });
    const view = (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as { display: string; rev: number };
    expect(view.display).toBe('rendering'); // a scene still being submitted is not a scene to retry
    const held = await doClip(id, keys[1]!, { rev: view.rev });
    expect([held.status, await errorOf(held)]).toEqual([409, 'Clip cảnh 2 đang được gửi đi. Hãy đợi một chút.']);
    expect(await jobsOf(id)).toHaveLength(3);
    await patchScene(pool, id, keys[1]!, { submitting: ago(10 * 60_000) });
    expect((await doClip(id, keys[1]!, { rev: view.rev })).status).toBe(201);
    expect((await boardOf(id)).scenes[1].submitting).toBeUndefined();
  });

  test('a redo of a still another request is still making is 409; a redo the caps refuse is returned as is and counts no redo', async () => {
    const { id, imageBatch, keys } = await board();
    await patchScene(pool, id, keys[0]!, { submitting: new Date().toISOString() });
    const held = await doImages(id, { rev: 0, scene: keys[0] });
    expect([held.status, await errorOf(held)]).toEqual([409, 'Ảnh cảnh 1 đang được tạo.']);
    await patchScene(pool, id, keys[0]!, {}, ['submitting']);
    await pool.query('update settings set member_daily_usd_cap = 0 where id = 1');
    try {
      const capped = await doImages(id, { rev: 0, scene: keys[0] });
      expect([capped.status, await errorOf(capped)]).toEqual([429, CAP_MESSAGES.member_daily_usd]);
    } finally {
      await pool.query('update settings set member_daily_usd_cap = 1000 where id = 1');
    }
    expect(await jobsOf(imageBatch)).toHaveLength(3);
    const scene = (await boardOf(id)).scenes[0];
    expect([scene.redos, scene.submitting]).toEqual([0, undefined]);
  });

  test('a retry the caps refuse is returned as is, with no fresh clip tried and no input copied', async () => {
    const { id, keys } = await rendered(['failed', 'succeeded', 'succeeded']);
    const before = await inputs();
    await pool.query('update settings set member_daily_clip_cap = 3 where id = 1'); // the render's three clips fill the day
    try {
      const res = await doClip(id, keys[0]!, { rev: (await boardOf(id)).rev });
      expect([res.status, await errorOf(res)]).toEqual([429, CAP_MESSAGES.daily_clips]);
    } finally {
      await pool.query('update settings set member_daily_clip_cap = 1000 where id = 1');
    }
    expect(await jobsOf(id)).toHaveLength(3);
    expect(await inputs()).toBe(before);
    expect((await boardOf(id)).scenes[0].submitting).toBeUndefined();
  });

  test('the scene still model follows what a Run may name: a Vertex row with no usable account gives way to its fal twin', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, image_prices, sources, enabled, twin_of) values
         ('sb-vimg', 'vertex', 'gemini-sb-image', 'Still Vertex', 'image', '{image}', '{9:16}', '{}', 2, '{"1K": "0.0100"}', '{}', true, null),
         ('sb-fimg', 'fal', 'x-fimg', 'Still fal', 'image', '{image}', '{9:16}', '{}', 2, '{"1K": "0.0300"}', '{}', true, 'sb-vimg')`,
    );
    try {
      await pool.query('update settings set vertex_active_project = null where id = 1');
      expect(await sceneImageModel(pool, '9:16', await falBalance())).toEqual({ id: 'sb-fimg', resolution: '1K', estimateUsd: '0.0300', maxImages: 2, anchoredUsd: '0.0300', isMock: false });
    } finally {
      await pool.query(`update model_configs set enabled = false where id in ('sb-vimg', 'sb-fimg')`);
    }
  });
});

describe('second review: a still being made holds the render and the edits that would lose it', () => {
  test('a render while a scene’s still is still being made is 409 with the reason and makes nothing; a lapsed mark does not hold it', async () => {
    const { id, keys } = await board();
    await patchScene(pool, id, keys[1]!, { submitting: new Date().toISOString() });
    const held = await doRender(id, { rev: 0, maxUsd: 1 });
    expect([held.status, await errorOf(held)]).toEqual([409, 'Ảnh cảnh 2 đang được tạo. Hãy đợi xong rồi làm video.']);
    expect(await jobsOf(id)).toHaveLength(0);
    expect([(await boardOf(id)).status, (await boardOf(id)).scenes[1].submitting]).toEqual(['draft', expect.any(String)]); // the mark is not overwritten
    await patchScene(pool, id, keys[1]!, { submitting: ago(10 * 60_000) });
    expect((await doRender(id, { rev: 0, maxUsd: 1 })).status).toBe(201);
  });

  test('an edit that changes or drops the prompt of a scene whose still is being made is 409; other edits pass', async () => {
    const { id, keys } = await board();
    await patchScene(pool, id, keys[0]!, { submitting: new Date().toISOString() });
    const scenes = (await boardOf(id)).scenes as { key: string; vi: string; image: string; motion: string }[];
    const texts = scenes.map(({ key, vi, image, motion }) => ({ key, vi, image, motion }));
    const changed = await doPatch(id, { rev: 0, scenes: texts.map((t, i) => (i === 0 ? { ...t, image: `${t.image} at dusk` } : t)) });
    expect([changed.status, await errorOf(changed)]).toEqual([409, 'Ảnh cảnh 1 đang được tạo. Hãy đợi xong rồi sửa.']);
    expect((await doPatch(id, { rev: 0, scenes: [...texts.slice(1), { vi: 'more', image: 'more', motion: 'more' }] })).status).toBe(409);
    const other = await doPatch(id, { rev: 0, scenes: texts.map((t, i) => (i === 1 ? { ...t, image: `${t.image} at dusk` } : i === 0 ? { ...t, vi: 'new words' } : t)) });
    expect(other.status).toBe(200);
  });
});

describe('what a board cost so far', () => {
  /** A ledger row for `jobId`, on its user, team and workspace. */
  const spend = (jobId: string, usd: string, kind = 'estimate') =>
    pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, workspace_id)
       select $3, $2, to_char(now(), 'YYYY-MM'), current_date, user_id, team_id, id, workspace_id from jobs where id = $1`,
      [jobId, usd, kind],
    );
  const writeCost = (ref: string, usd: string) =>
    pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, is_final, ref, workspace_id)
       select 'llm', $2, to_char(now(), 'YYYY-MM'), current_date, id, team_id, true, $3, 'ws_vet' from users where id = $1`,
      [userId, usd, ref],
    );
  type Costs = { spentUsd: string; scenes: { key: string; spentUsd: string }[] };
  const costsOf = async (id: string) => (await (await one.GET(call(`/api/storyboards/${id}`), ctx(id))).json()) as Costs;

  test('each scene counts its stills with the redos and its clips with the retries (net of a released one); the total adds the writer calls of this board only', async () => {
    const { id, keys } = await board();
    const firsts = (await boardOf(id)).scenes.map((s: { imageJobId: string }) => s.imageJobId);
    for (const [i, usd] of ['0.0420', '0.0540', '0.0540'].entries()) await spend(firsts[i], usd);
    await writeCost(`llm:storyboard:${id}:write:0`, '0.0010');
    await writeCost(`llm:storyboard:${id}:write:3`, '0.0020');
    await writeCost(`llm:storyboard:${randomUUID()}:write:0`, '0.5000'); // another board's write

    // A redo of scene 1: its replaced still stays on the scene's cost.
    expect((await doImages(id, { rev: 0, scene: keys[0] })).status).toBe(201);
    const after = (await boardOf(id)).scenes[0] as { imageJobId: string; pastJobIds: string[] };
    expect(after.pastJobIds).toEqual([firsts[0]]);
    const { assetId } = await still(userId, randomUUID(), '9:16');
    await pool.query(`update jobs set status = 'succeeded', output_asset_id = $2 where id = $1`, [after.imageJobId, assetId]);
    expect(await costsOf(id)).toMatchObject({ spentUsd: '0.1950', scenes: keys.map((key, i) => ({ key, spentUsd: ['0.0840', '0.0540', '0.0540'][i] })) });

    // The clips; scene 2's fails unbilled (released to 0) and its retry replaces it on the scene.
    expect((await doRender(id, { rev: (await boardOf(id)).rev, maxUsd: 10 })).status).toBe(201);
    const [, c2] = (await jobsOf(id)).map((j) => j.id as string);
    await pool.query(`update jobs set status = 'failed' where id = $1`, [c2]);
    await spend(c2!, '-0.1250', 'release');
    expect((await doClip(id, keys[1]!, { rev: (await boardOf(id)).rev })).status).toBe(201);
    expect((await boardOf(id)).scenes[1].pastJobIds).toEqual([c2]);
    const costs = await costsOf(id);
    expect(costs.scenes.map((s) => s.spentUsd)).toEqual(['0.2090', '0.1790', '0.1790']); // 0.042 + 0.042 + 0.125; 0.054 + 0 + 0.125; 0.054 + 0.125
    expect(costs.spentUsd).toBe('0.5700'); // the scenes plus 0.003 of writes
  });

  test('a deleted scene’s still stays in the board’s total, and a board with nothing booked costs 0', async () => {
    const { id, keys } = await board();
    const firsts = (await boardOf(id)).scenes.map((s: { imageJobId: string }) => s.imageJobId);
    await spend(firsts[2], '0.0540');
    expect(await costsOf(id)).toMatchObject({ spentUsd: '0.0540', scenes: [{ spentUsd: '0.0000' }, { spentUsd: '0.0000' }, { spentUsd: '0.0540' }] });
    const texts = (await boardOf(id)).scenes.map((s: { key: string; vi: string; image: string; motion: string }) => ({ key: s.key, vi: s.vi, image: s.image, motion: s.motion }));
    const added = { vi: 'New', image: 'the product in a hand', motion: 'tilt up' };
    expect((await doPatch(id, { rev: 0, scenes: [...texts.slice(0, 2), added] })).status).toBe(200);
    const costs = await costsOf(id);
    expect([costs.spentUsd, costs.scenes.map((s) => s.spentUsd), costs.scenes.some((s) => s.key === keys[2])]).toEqual(['0.0540', ['0.0000', '0.0000', '0.0000'], false]);
  });

  test('another member cannot read a board’s costs', async () => {
    const { id } = await board();
    expect((await one.GET(call(`/api/storyboards/${id}`, 'GET', undefined, otherCookie), ctx(id))).status).toBe(404);
  });

  test('the History list carries scene 1’s still for its thumbnail, and none once that still is deleted', async () => {
    const { id } = await board();
    const first = (await boardOf(id)).scenes[0].imageJobId as string;
    const asset = (await pool.query('select output_asset_id from jobs where id = $1', [first])).rows[0].output_asset_id as string;
    const listed = async () => ((await (await list.GET(call('/api/storyboards'))).json()) as { boards: { id: string; aspect: string; stillAssetId: string | null }[] }).boards.find((b) => b.id === id);
    expect(await listed()).toMatchObject({ aspect: '9:16', stillAssetId: asset });
    await pool.query('update jobs set deleted_at = now() where id = $1', [first]);
    expect((await listed())!.stillAssetId).toBeNull();
  });
});

describe('an agent connection (Connect AI, owner decision 2026-12-05)', () => {
  type Dry = { error: string; estimateUsd: string | null; confirmToken: string };
  /** A personal access token of the member in ws_vet, read-only with `readOnly`. */
  async function pat(readOnly = false): Promise<{ id: string; token: string }> {
    const { id, hash, token } = newPat();
    await pool.query(`insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash, expires_at, read_only) values ($1, $2, 'ws_vet', 'pat', 'test', $3, now() + interval '1 day', $4)`, [
      id,
      userId,
      hash,
      readOnly,
    ]);
    return { id, token };
  }
  const bearer = (path: string, body: unknown, token: string, confirm?: string, method = 'POST') =>
    new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(confirm && { 'x-cvs-confirm': confirm }) }, body: JSON.stringify(body) });
  const confirms = async () => (await pool.query('select count(*)::int as n from agent_confirms')).rows[0].n as number;

  test('render: a dry run is 428 with the total and leaves the board as it was; the confirmed resend makes every clip with no confirm per job, and a resend replays', async () => {
    const a = await pat();
    const { id } = await board();
    const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const before = [await boardOf(id), await inputs(), await confirms()];
    const dry = await send();
    expect(dry.status).toBe(428);
    const d = (await dry.json()) as Dry;
    // Three clips of 5 s on sb-clip at $0.025/s.
    expect(d).toMatchObject({ error: 'confirm_required', estimateUsd: '0.3750' });
    expect([await boardOf(id), await inputs(), await confirms()]).toEqual(before);
    expect(await jobsOf(id)).toEqual([]);

    const made = await send(d.confirmToken);
    expect(made.status).toBe(201);
    expect((await boardOf(id)).status).toBe('rendering');
    expect((await pool.query(`select api_token_id from jobs where params->>'batch' = $1`, [id])).rows).toEqual(Array(3).fill({ api_token_id: a.id }));
    // One confirm for the render, none per clip.
    expect(await confirms()).toBe((before[2] as number) + 1);
    const again = await send(d.confirmToken);
    expect([again.status, again.headers.get('x-cvs-replay'), await again.json()]).toEqual([201, '1', { id }]);
    expect(await jobsOf(id)).toHaveLength(3);
  });

  test('render: a confirm for another price is 409 confirm_stale with the new price, and the board stays as it was', async () => {
    const a = await pat();
    const { id } = await board();
    const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const { confirmToken } = (await (await send()).json()) as Dry;
    const before = [await boardOf(id), await inputs(), await confirms()];
    await pool.query(`update model_configs set usd_per_second = 0.03 where id = 'sb-clip'`);
    try {
      const stale = await send(confirmToken);
      expect([stale.status, ((await stale.json()) as Dry).estimateUsd]).toEqual([409, '0.4500']);
      expect([await boardOf(id), await inputs(), await confirms()]).toEqual(before);
      expect(await jobsOf(id)).toEqual([]);
    } finally {
      await pool.query(`update model_configs set usd_per_second = 0.025 where id = 'sb-clip'`);
    }
  });

  test('clip: a retry is confirmed at the failed clip model’s price before the scene is claimed, then made as its one retry', async () => {
    const a = await pat();
    const { id, keys, clips } = await rendered(['succeeded', 'failed', 'succeeded']);
    const rev = (await boardOf(id)).rev;
    const send = (confirm?: string) => clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[1]}/clip`, { rev }, a.token, confirm), { params: Promise.resolve({ id, key: keys[1]! }) });
    const before = await boardOf(id);
    const dry = await send();
    expect(dry.status).toBe(428);
    const d = (await dry.json()) as Dry;
    expect(d.estimateUsd).toBe('0.1250');
    expect(await boardOf(id)).toEqual(before);
    const made = await send(d.confirmToken);
    expect(made.status).toBe(201);
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(4);
    expect(jobs.at(-1)!.retry_of).toBe(clips[1]);
    // Another model is confirmed at that model's price.
    await pool.query(`update jobs set status = 'failed' where id = $1`, [jobs.at(-1)!.id]);
    const body = { rev: (await boardOf(id)).rev, modelId: 'sb-cheap' };
    const other = (c?: string) => clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[1]}/clip`, body, a.token, c), { params: Promise.resolve({ id, key: keys[1]! }) });
    const quote = (await (await other()).json()) as Dry;
    expect(quote.estimateUsd).toBe('0.1000');
    expect((await other(quote.confirmToken)).status).toBe(201);
    expect((await jobsOf(id)).at(-1)).toMatchObject({ retry_of: null, model: 'sb-cheap' });
  });

  test('images: a dry run is 428 with the scene 1 image price and claims nothing; the confirmed resend makes the image', async () => {
    const a = await pat();
    const b = await board({ stills: false });
    const send = (confirm?: string) => images.POST(bearer(`/api/storyboards/${b.id}/images`, { rev: 0 }, a.token, confirm), ctx(b.id));
    const before = await boardOf(b.id);
    const dry = await send();
    expect(dry.status).toBe(428);
    const d = (await dry.json()) as Dry;
    expect(d.estimateUsd).toBe((await sceneImageModel(pool, '9:16', await falBalance()))!.estimateUsd);
    expect(await boardOf(b.id)).toEqual(before);
    expect((await send(d.confirmToken)).status).toBe(201);
    expect(await jobsOf(b.imageBatch)).toHaveLength(1);
  });

  test('a new board is confirmed with no upfront price (its AI write), as an analysis is, and replays its id', async () => {
    const a = await pat();
    const body = { idea: 'a hoodie for an agent', productAssetId: 'prod', aspect: '9:16' };
    const boards = async () => (await pool.query('select count(*)::int as n from storyboards')).rows[0].n as number;
    const n = await boards();
    const dry = await list.POST(bearer('/api/storyboards', body, a.token));
    const d = (await dry.json()) as Dry;
    expect([dry.status, d.estimateUsd, await boards()]).toEqual([428, null, n]);
    const made = await list.POST(bearer('/api/storyboards', body, a.token, d.confirmToken));
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const again = await list.POST(bearer('/api/storyboards', body, a.token, d.confirmToken));
    expect([again.status, await again.json(), await boards()]).toEqual([201, { id }, n + 1]);
    // The board names the connection, so its writer calls count on that connection's monthly limit; a board made on the web names none.
    const { bookLlm } = await import('@cvs/core/ledger');
    const web = await board();
    for (const b of [id, web.id]) expect(await bookLlm(pool, { storyboard: b, step: 'write' }, { costUsd: 0.004, provider: 'fal', model: 'google/gemini-2.5-flash' })).toBe(true);
    const booked = await pool.query(`select ref, api_token_id from cost_entries where ref in ($1, $2) order by ref = $1 desc`, [`llm:storyboard:${id}:write`, `llm:storyboard:${web.id}:write`]);
    expect(booked.rows.map((r) => r.api_token_id)).toEqual([a.id, null]);
  });

  test('a read-only connection reads a board and is refused every storyboard write', async () => {
    const a = await pat(true);
    const { id, keys } = await board();
    expect((await one.GET(new Request(`http://localhost/api/storyboards/${id}`, { headers: { authorization: `Bearer ${a.token}` } }), ctx(id))).status).toBe(200);
    const writes = [
      list.POST(bearer('/api/storyboards', { idea: 'x', productAssetId: 'prod', aspect: '9:16' }, a.token)),
      one.PATCH(bearer(`/api/storyboards/${id}`, { rev: 0, modelId: 'sb-clip' }, a.token, undefined, 'PATCH'), ctx(id)),
      one.DELETE(bearer(`/api/storyboards/${id}`, {}, a.token, undefined, 'DELETE'), ctx(id)),
      rewrite.POST(bearer(`/api/storyboards/${id}/rewrite`, { rev: 0 }, a.token), ctx(id)),
      images.POST(bearer(`/api/storyboards/${id}/images`, { rev: 0 }, a.token), ctx(id)),
      render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token), ctx(id)),
      seamless.POST(bearer(`/api/storyboards/${id}/seamless`, { rev: 0, maxUsd: 10 }, a.token), ctx(id)),
      clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[0]}/clip`, { rev: 0 }, a.token), { params: Promise.resolve({ id, key: keys[0]! }) }),
      join.POST(bearer(`/api/storyboards/${id}/join`, {}, a.token), ctx(id)),
    ];
    for (const res of await Promise.all(writes)) expect([res.status, await errorOf(res)]).toEqual([403, 'read_only']);
    expect((await boardOf(id)).rev).toBe(0);
    expect(await jobsOf(id)).toEqual([]);
  });

  test('render: a clip whose price rose after the confirm is refused by its job (confirm_stale), with nothing reserved or booked at the new price', async () => {
    const a = await pat();
    const { id } = await board();
    const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const { confirmToken, estimateUsd } = (await (await send()).json()) as Dry;
    expect(estimateUsd).toBe('0.3750');
    // The price rises in the very transaction that spends the confirm, so it is the price every clip's job then reads (the window between the charge and the jobs).
    await pool.query(`create or replace function sb_raise_price() returns trigger language plpgsql as $$ begin update model_configs set usd_per_second = 0.05 where id = 'sb-clip'; return new; end $$`);
    await pool.query('create trigger sb_raise_price after insert on agent_confirms for each row execute function sb_raise_price()');
    try {
      const res = await send(confirmToken);
      expect([res.status, await res.json()]).toEqual([409, { error: 'confirm_stale', estimateUsd: '0.2500' }]);
      expect(await jobsOf(id)).toEqual([]);
      expect(await ledgerOf(id)).toEqual([]);
      expect((await boardOf(id)).status).toBe('draft');
    } finally {
      await pool.query('drop trigger sb_raise_price on agent_confirms');
      await pool.query('drop function sb_raise_price()');
      await pool.query(`update model_configs set usd_per_second = 0.025 where id = 'sb-clip'`);
    }
  });

  test('render: a confirmed send whose claim fails does not spend the confirm, and the same confirm makes the clips once the board is free', async () => {
    const a = await pat();
    const { id, keys } = await board();
    const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const { confirmToken } = (await (await send()).json()) as Dry;
    const nonce = confirmToken.split('.')[0];
    // Another request is making scene 2's still meanwhile: the claim fails.
    await patchScene(pool, id, keys[1]!, { submitting: new Date().toISOString() });
    const before = [await boardOf(id), await confirms()];
    const busy = await send(confirmToken);
    expect([busy.status, await errorOf(busy)]).toEqual([409, 'Ảnh cảnh 2 đang được tạo. Hãy đợi xong rồi làm video.']);
    expect([await boardOf(id), await confirms()]).toEqual(before);
    expect((await pool.query('select 1 from agent_confirms where nonce = $1', [nonce])).rowCount).toBe(0);
    await patchScene(pool, id, keys[1]!, {}, ['submitting']);
    expect((await send(confirmToken)).status).toBe(201);
    expect(await jobsOf(id)).toHaveLength(3);
  });

  test('seamless: a dry run is 428 with the job price and leaves the board as it was; the confirmed resend makes the job, and a resend replays', async () => {
    const a = await pat();
    const { id } = await board();
    const send = (confirm?: string) => seamless.POST(bearer(`/api/storyboards/${id}/seamless`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const before = [await boardOf(id), await inputs()];
    const dry = await send();
    const d = (await dry.json()) as Dry;
    // 0.157 x 3 s x 3 scenes.
    expect([dry.status, d.estimateUsd]).toEqual([428, '1.4130']);
    expect([await boardOf(id), await inputs()]).toEqual(before);
    expect((await send(d.confirmToken)).status).toBe(201);
    expect((await jobsOf(id)).map((j) => j.model)).toEqual(['sb-seamless']);
    const again = await send(d.confirmToken);
    expect([again.status, again.headers.get('x-cvs-replay'), await again.json()]).toEqual([201, '1', { id }]);
    expect(await jobsOf(id)).toHaveLength(1);
  });

  test('rewrite: a dry run is 428 with no upfront price and keeps the board at its rev', async () => {
    const a = await pat();
    const { id } = await board();
    const before = await boardOf(id);
    const dry = await rewrite.POST(bearer(`/api/storyboards/${id}/rewrite`, { rev: 0 }, a.token), ctx(id));
    expect([dry.status, ((await dry.json()) as Dry).estimateUsd]).toEqual([428, null]);
    expect(await boardOf(id)).toEqual(before);
  });

  test('images: with scene 1 done, the price is every other scene at the anchored price, and the confirmed resend makes them', async () => {
    const a = await pat();
    const b = await board({ stills: false });
    const first = await still(userId, b.imageBatch, '9:16');
    await patchScene(pool, b.id, b.keys[0]!, { imageJobId: first.jobId });
    const model = (await sceneImageModel(pool, '9:16', await falBalance()))!;
    expect(model.maxImages).toBeGreaterThanOrEqual(2);
    const send = (confirm?: string) => images.POST(bearer(`/api/storyboards/${b.id}/images`, { rev: 0 }, a.token, confirm), ctx(b.id));
    const dry = await send();
    const d = (await dry.json()) as Dry;
    expect([dry.status, d.estimateUsd]).toEqual([428, (Number(model.anchoredUsd) * 2).toFixed(4)]);
    expect((await send(d.confirmToken)).status).toBe(201);
    expect(await jobsOf(b.imageBatch)).toHaveLength(3);
  });

  test('render on a mock row is confirmed at 0.0000', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('sb-mock', 'mock', 'mock', 'Mock', '{9:16}', '{5}', 1, '480p', 0.03, '{}', true)`,
    );
    try {
      const a = await pat();
      const { id } = await board({ model: 'sb-mock' });
      const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
      const dry = await send();
      const d = (await dry.json()) as Dry;
      expect([dry.status, d.estimateUsd]).toEqual([428, '0.0000']);
      expect((await send(d.confirmToken)).status).toBe(201);
      expect((await jobsOf(id)).map((j) => j.model)).toEqual(['sb-mock', 'sb-mock', 'sb-mock']);
    } finally {
      await pool.query(`update model_configs set enabled = false where id = 'sb-mock'`);
    }
  });

  test('clip: a retry on a model turned off or with no price for the clip is refused for an agent before any confirm', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('sb-off', 'fal', 'x-off', 'Off', '{9:16}', '{5}', 1, '480p', 0.025, '{}', false)`,
    );
    const a = await pat();
    // Turned off since; and sound asked on a model with no sound price (usdPerSecondFor has none).
    for (const change of [`update jobs set model = 'sb-off' where id = $1`, `update jobs set params = params || '{"audio": "on"}' where id = $1`]) {
      const { id, keys, clips } = await rendered(['succeeded', 'failed', 'succeeded']);
      await pool.query(change, [clips[1]]);
      const before = [await boardOf(id), await confirms()];
      const res = await clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[1]}/clip`, { rev: (await boardOf(id)).rev }, a.token), { params: Promise.resolve({ id, key: keys[1]! }) });
      expect([res.status, await errorOf(res)]).toEqual([409, MODEL_OFF]);
      expect([await boardOf(id), await confirms()]).toEqual(before);
      expect(await jobsOf(id)).toHaveLength(3);
    }
  });

  /** Two sends of one confirm at once: one makes the work, the other (refused under the lock as stale) answers with the winner's replay. */
  const both = async (send: () => Promise<Response>, id: string) => {
    const answers = await Promise.all([send(), send()]);
    const replayed = answers.filter((r) => r.headers.get('x-cvs-replay') === '1');
    expect(answers.map((r) => r.status)).toEqual([201, 201]);
    expect(replayed).toHaveLength(1);
    expect(await replayed[0]!.json()).toEqual({ id });
  };

  test('render: two sends of one confirm at once give one render and one replay, with one set of clips', async () => {
    const a = await pat();
    const { id } = await board();
    const send = (confirm?: string) => render.POST(bearer(`/api/storyboards/${id}/render`, { rev: 0, maxUsd: 10 }, a.token, confirm), ctx(id));
    const { confirmToken } = (await (await send()).json()) as Dry;
    await both(() => send(confirmToken), id);
    expect(await jobsOf(id)).toHaveLength(3);
  });

  test('clip: two sends of one retry confirm at once give one retry and one replay', async () => {
    const a = await pat();
    const { id, keys } = await rendered(['succeeded', 'failed', 'succeeded']);
    const rev = (await boardOf(id)).rev;
    const send = (confirm?: string) => clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[1]}/clip`, { rev }, a.token, confirm), { params: Promise.resolve({ id, key: keys[1]! }) });
    const { confirmToken } = (await (await send()).json()) as Dry;
    await both(() => send(confirmToken), id);
    expect(await jobsOf(id)).toHaveLength(4);
  });

  test('clip: a retry is confirmed at the price its job reserves on a model that bills its input images', async () => {
    const a = await pat();
    const { id, keys } = await rendered(['succeeded', 'failed', 'succeeded']);
    const was = (await pool.query(`select endpoint from model_configs where id = 'sb-clip'`)).rows[0].endpoint as string;
    await pool.query(`update model_configs set endpoint = 'xai/grok-imagine-video/reference-to-video' where id = 'sb-clip'`);
    try {
      const rev = (await boardOf(id)).rev;
      const send = (confirm?: string) => clip.POST(bearer(`/api/storyboards/${id}/scenes/${keys[1]}/clip`, { rev }, a.token, confirm), { params: Promise.resolve({ id, key: keys[1]! }) });
      const { confirmToken, estimateUsd } = (await (await send()).json()) as Dry;
      expect(estimateUsd).toBe('0.1270'); // 0.125 + 0.002 for the still
      expect((await send(confirmToken)).status).toBe(201);
      expect((await pool.query(`select usd::text from cost_entries c join jobs j on j.id = c.job_id where j.params->>'batch' = $1 order by j.created_at desc limit 1`, [id])).rows[0].usd).toBe('0.1270');
    } finally {
      await pool.query(`update model_configs set endpoint = $1 where id = 'sb-clip'`, [was]);
    }
  });

  const createBody = { idea: 'a hoodie for an agent, again', productAssetId: 'prod', aspect: '9:16' };
  const boards = async () => (await pool.query('select count(*)::int as n from storyboards where user_id = $1', [userId])).rows[0].n as number;

  test('a new board whose write cannot be queued is 503 and leaves its confirm unspent, as an analysis does: the resend writes a new board', async () => {
    const a = await pat();
    const create = (confirm?: string) => list.POST(bearer('/api/storyboards', createBody, a.token, confirm));
    const { confirmToken } = (await (await create()).json()) as Dry;
    const send = vi.spyOn(await boss(), 'send').mockRejectedValueOnce(new Error('queue down'));
    try {
      const n = await boards();
      const lost = await create(confirmToken);
      expect(lost.status).toBe(503);
      expect((await pool.query('select 1 from agent_confirms where nonce = $1', [confirmToken.split('.')[0]])).rowCount).toBe(0);
      const again = await create(confirmToken);
      expect([again.status, again.headers.get('x-cvs-replay')]).toEqual([201, null]);
      const { id } = (await again.json()) as { id: string };
      expect((await boardOf(id)).status).toBe('writing');
      expect([send.mock.calls.length, await boards()]).toEqual([2, n + 2]);
    } finally {
      send.mockRestore();
    }
  });

  test("two sends of one create confirm at the day's last write give one board and one replay", async () => {
    const a = await pat();
    const create = (confirm?: string) => list.POST(bearer('/api/storyboards', createBody, a.token, confirm));
    const { confirmToken } = (await (await create()).json()) as Dry;
    // Fill the member's day to one write left with boards still writing (booked writes are append-only), failed afterwards with the new board.
    const since = (await pool.query('select now() as t')).rows[0].t as Date;
    const left = STORYBOARD_WRITES_PER_DAY - 1 - (await writesToday(pool, userId));
    for (let i = 0; i < left; i++) await board({ status: 'writing', scenes: 0 });
    try {
      const n = await boards();
      const answers = await Promise.all([create(confirmToken), create(confirmToken)]);
      expect(answers.map((r) => r.status)).toEqual([201, 201]);
      expect(answers.filter((r) => r.headers.get('x-cvs-replay') === '1')).toHaveLength(1);
      const [x, y] = (await Promise.all(answers.map((r) => r.json()))) as { id: string }[];
      expect(x).toEqual(y);
      expect(await boards()).toBe(n + 1);
    } finally {
      await pool.query(`update storyboards set status = 'failed' where user_id = $1 and status = 'writing' and created_at >= $2`, [userId, since]);
    }
  });
});
