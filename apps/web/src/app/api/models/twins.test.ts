// Migration 0075 on the real rows: of a pair of duplicate models one is offered (cheaper first, fal on a tie), the dearer one only while its twin cannot serve, and a job
// BytePlus refused for a real person can be sent once to the fal twin. Against a disposable database on the compose Postgres.
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const testDb = await createTestDatabase();
process.env.DATABASE_URL = testDb.url;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('hex');
process.env.APP_URL = 'http://localhost';

const { auth, pool } = await import('@/lib/auth');
const { stopBoss } = await import('@/lib/queue');
const { forgetFalBalance } = await import('@/lib/provider-credit');
const { GET: videoModels } = await import('./route');
const { GET: imageModels } = await import('../image-models/route');
const { GET: listJobs, POST: postJob } = await import('../jobs/route');

const PASSWORD = 'correct-horse-battery';
const REAL_PERSON = 'BytePlus: InputImageSensitiveContentDetected.PrivacyInformation';
let cookie = '';
let userId = '';

const as = (path: string, init: RequestInit = {}) => new Request(`http://localhost${path}`, { ...init, headers: { cookie, 'content-type': 'application/json' } });
const video = async () => ((await (await videoModels(as('/api/models?ratio=9:16&durationSec=8'))).json()) as { models: { id: string }[] }).models.map((m) => m.id);
const image = async () => ((await (await imageModels(as('/api/image-models?feature=image'))).json()) as { models: { id: string }[] }).models.map((m) => m.id);
const only = (ids: string[]) => pool.query(`update model_configs set enabled = (id = any($1))`, [ids]);
const vertex = (project: string | null) => pool.query('update settings set vertex_active_project = $1 where id = 1', [project]);
const create = (body: unknown) => postJob(as('/api/jobs', { method: 'POST', body: JSON.stringify(body) }));
const newJob = (modelId: string) => create({ assetIds: ['img'], modelId, presetId: 'gentle-push-in', ratio: '9:16', durationSec: 8 });

beforeAll(async () => {
  userId = (await auth.api.createUser({ body: { email: 'member@example.test', name: 'Member', password: PASSWORD, role: 'member' } })).user.id;
  const res = await auth.api.signInEmail({ body: { email: 'member@example.test', password: PASSWORD }, asResponse: true });
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('img', $1, 'input', 'img', 'a.png', 'image/png', 1, 'ws_vet')`, [userId]);
  await pool.query('update settings set member_daily_clip_cap = 1000, member_daily_usd_cap = 1000, member_monthly_usd_cap = 1000, monthly_cap_usd = 100000 where id = 1');
});

afterAll(async () => {
  try {
    await stopBoss();
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

describe('the image picker', () => {
  test('offers the cheaper Vertex row alone, and the fal row alone when the Vertex credits ended or the Vertex row is off', async () => {
    await only(['nano-banana-pro', 'nano-banana-pro-vertex']);
    await vertex('project-one');
    expect(await image()).toEqual(['nano-banana-pro-vertex']);

    await vertex(null); // the worker's credits guard found no usable account
    expect(await image()).toEqual(['nano-banana-pro']);

    await vertex('project-one');
    await only(['nano-banana-pro']); // the Admin switched the Vertex row off
    expect(await image()).toEqual(['nano-banana-pro']);
  });

  test('offers the BytePlus row alone while both are on, whatever the Vertex accounts say', async () => {
    await only(['seedream-5-pro', 'seedream-5-pro-byteplus']);
    await vertex(null);
    expect(await image()).toEqual(['seedream-5-pro-byteplus']);
  });
});

describe('the video picker', () => {
  test('offers Veo 3.1 on Vertex (0093), with its fal twin only in place of it when the Vertex row is off or no Vertex account can serve', async () => {
    await only(['veo-3.1', 'veo-3.1-vertex']);
    await vertex('project-one');
    expect(await video()).toEqual(['veo-3.1-vertex']);

    await vertex(null); // the credits ended, or the day before they expire
    expect(await video()).toEqual(['veo-3.1']);

    await vertex('project-one');
    await only(['veo-3.1']); // the Vertex row switched off
    expect(await video()).toEqual(['veo-3.1']);

    await only(['veo-3.1', 'veo-3.1-vertex']);
    vi.stubGlobal('fetch', async (url: string) => (url.startsWith('https://api.fal.ai/v1/account/billing') ? Response.json({ credits: { current_balance: 0.5, currency: 'USD' } }) : new Response('unexpected', { status: 500 })));
    process.env.FAL_KEY = 'fal-fixture-value'; // a made-up value, never a real key
    forgetFalBalance();
    try {
      expect(await video()).toEqual(['veo-3.1-vertex']); // fal's 0.50 does not matter while Vertex serves
      await vertex(null);
      expect(await video()).toEqual(['veo-3.1']); // neither can serve: the fal row stays, locked by the picker
    } finally {
      vi.unstubAllGlobals();
      process.env.FAL_KEY = ''; // vitest.setup.ts
      forgetFalBalance();
    }
  });

  test('pre-selects the best Vertex model in Create Video and Marketing Studio while the active Vertex account runs on credits alone, whatever a fal model scores, and ranks as before otherwise', async () => {
    const before = (await pool.query(`select id, features, pass_seed_passes, pass_seed_total from model_configs where id in ('kling-o3-pro', 'veo-3.1-vertex')`)).rows;
    await pool.query(`update model_configs set pass_seed_passes = 9, pass_seed_total = 10 where id = 'kling-o3-pro'`);
    await pool.query(`update model_configs set features = array_append(features, 'marketing') where id = 'veo-3.1-vertex' and 'marketing' <> all(features)`);
    await pool.query(`insert into vertex_accounts (project_id, stop_when_credits_end) values ('t-paid', false)`);
    await only(['kling-o3-pro', 'veo-3.1', 'veo-3.1-vertex']);
    const pick = async (project: string | null, feature = 'video') => {
      await vertex(project);
      const res = (await (await videoModels(as(`/api/models?feature=${feature}&ratio=9:16&durationSec=8`))).json()) as { models: { id: string; recommended: boolean }[]; defaultModelId: string | null };
      return [res.defaultModelId, res.models.find((m) => m.recommended)?.id];
    };
    try {
      expect(await pick(null)).toEqual(['kling-o3-pro', 'kling-o3-pro']);
      expect(await pick('t-paid')).toEqual(['kling-o3-pro', 'kling-o3-pro']); // an account that may bill money
      expect(await pick('cvs-vertex')).toEqual(['veo-3.1-vertex', 'veo-3.1-vertex']); // credits only, though it scores less
      expect(await pick('cvs-vertex', 'marketing')).toEqual(['veo-3.1-vertex', 'veo-3.1-vertex']); // Marketing Studio too
      expect(await pick('t-paid', 'marketing')).toEqual(['kling-o3-pro', 'kling-o3-pro']);
      expect(await pick(null, 'marketing')).toEqual(['kling-o3-pro', 'kling-o3-pro']); // credits ended: back to the best score
    } finally {
      await vertex(null);
      await pool.query(`delete from vertex_accounts where project_id = 't-paid'`);
      for (const r of before) await pool.query('update model_configs set features = $2, pass_seed_passes = $3, pass_seed_total = $4 where id = $1', [r.id, r.features, r.pass_seed_passes, r.pass_seed_total]);
    }
  });

  test('pre-selects the BytePlus Seedance 2.0 pack model while the pack has tokens left, unless the Vertex credits in use end before it expires', async () => {
    const before = (await pool.query(`select id, features, pass_seed_passes, pass_seed_total from model_configs where id in ('kling-o3-pro', 'veo-3.1-vertex', 'seedance-2.0-byteplus')`)).rows;
    const credits = (await pool.query(`select to_char(credit_expires_on, 'YYYY-MM-DD') as day from vertex_accounts where project_id = 'cvs-vertex'`)).rows[0];
    const packBefore = (await pool.query(`select byteplus_pack_total_tokens as t, byteplus_pack_tokens as k, byteplus_pack_as_of as a, byteplus_pack_expires_at as e from settings where id = 1`)).rows[0];
    await pool.query(`update model_configs set pass_seed_passes = 9, pass_seed_total = 10 where id = 'kling-o3-pro'`);
    await pool.query(`update model_configs set pass_seed_passes = 1, pass_seed_total = 10 where id = 'seedance-2.0-byteplus'`);
    await pool.query(`update model_configs set features = array_append(features, 'marketing') where id = 'veo-3.1-vertex' and 'marketing' <> all(features)`);
    await only(['kling-o3-pro', 'veo-3.1', 'veo-3.1-vertex', 'seedance-2.0', 'seedance-2.0-byteplus']);
    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    const setPack = (tokens: number, expires: Date) =>
      pool.query(`update settings set byteplus_pack_total_tokens = 7000000, byteplus_pack_tokens = $1, byteplus_pack_as_of = now() - interval '1 minute', byteplus_pack_expires_at = $2 where id = 1`, [tokens, expires]);
    const pick = async (project: string | null, feature = 'video', extra = '') => {
      await vertex(project);
      const res = (await (await videoModels(as(`/api/models?feature=${feature}&ratio=9:16&durationSec=8${extra}`))).json()) as { models: { id: string; recommended: boolean }[]; defaultModelId: string | null };
      return [res.defaultModelId, res.models.find((m) => m.recommended)?.id];
    };
    try {
      await pool.query(`update vertex_accounts set credit_expires_on = $1 where project_id = 'cvs-vertex'`, [days(10).toISOString().slice(0, 10)]);
      await setPack(6_645_442, days(40));
      expect(await pick(null)).toEqual(['seedance-2.0-byteplus', 'seedance-2.0-byteplus']); // no Vertex credits: the pack, though Kling scores more
      expect(await pick(null, 'marketing')).toEqual(['seedance-2.0-byteplus', 'seedance-2.0-byteplus']);
      expect(await pick('cvs-vertex')).toEqual(['veo-3.1-vertex', 'veo-3.1-vertex']); // the credits end first: they go first
      await only(['kling-o3-pro', 'veo-3.1', 'veo-3.1-vertex', 'seedance-2.0-byteplus', 'seedance-2.0-reference']);
      expect(await pick(null, 'video', '&audioClips=1')).toEqual(['kling-o3-pro', 'kling-o3-pro']); // an audio clip runs on the fal twin: no pack tokens
      await only(['kling-o3-pro', 'veo-3.1', 'veo-3.1-vertex', 'seedance-2.0', 'seedance-2.0-byteplus']);
      await setPack(6_645_442, days(5));
      expect(await pick('cvs-vertex')).toEqual(['seedance-2.0-byteplus', 'seedance-2.0-byteplus']); // the pack ends first
      await setPack(0, days(40));
      expect(await pick(null)).toEqual(['kling-o3-pro', 'kling-o3-pro']); // used up: the best score again
      await setPack(6_645_442, days(-1));
      expect(await pick(null)).toEqual(['kling-o3-pro', 'kling-o3-pro']); // expired
    } finally {
      await vertex(null);
      await pool.query(`update settings set byteplus_pack_total_tokens = $1, byteplus_pack_tokens = $2, byteplus_pack_as_of = $3, byteplus_pack_expires_at = $4 where id = 1`, [packBefore.t, packBefore.k, packBefore.a, packBefore.e]);
      await pool.query(`update vertex_accounts set credit_expires_on = $1 where project_id = 'cvs-vertex'`, [credits?.day ?? null]);
      for (const r of before) await pool.query('update model_configs set features = $2, pass_seed_passes = $3, pass_seed_total = $4 where id = $1', [r.id, r.features, r.pass_seed_passes, r.pass_seed_total]);
    }
  });

  test('keeps the fal Omni row while the Vertex Omni row is off, and swaps to the Vertex row once it is on and an account can serve', async () => {
    await only(['gemini-omni-flash']);
    await vertex('project-one');
    expect(await video()).toEqual(['gemini-omni-flash']); // the owner has not enabled the Vertex row yet: nothing disappears from users
    await only(['gemini-omni-flash', 'gemini-omni-flash-vertex']);
    expect(await video()).toEqual(['gemini-omni-flash-vertex']);
    await vertex(null);
    expect(await video()).toEqual(['gemini-omni-flash']);
  });
});

describe('POST /api/jobs on a pair', () => {
  test('refuses the dearer row while its twin serves and the twin while it cannot, and creates nothing', async () => {
    await only(['gemini-omni-flash', 'gemini-omni-flash-vertex']);
    await vertex('project-one');
    const before = (await pool.query('select count(*)::int as n from jobs')).rows[0].n;
    const refused = await newJob('gemini-omni-flash');
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'the model is not offered now: its duplicate twin serves in its place' });
    expect((await pool.query('select count(*)::int as n from jobs')).rows[0].n).toBe(before);
    expect((await newJob('gemini-omni-flash-vertex')).status).toBe(201);

    await vertex(null);
    expect((await newJob('gemini-omni-flash-vertex')).status).toBe(400);
    expect((await newJob('gemini-omni-flash')).status).toBe(201);
  });
});

describe('a job BytePlus refused for a real person', () => {
  const failed = async (id: string, error: string, model = 'seedance-1.0-pro-byteplus', provider = 'byteplus') => {
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, error, workspace_id) values ($1, $2, 'team-unassigned', $3, $4, 'My own prompt.', '9:16', 5, '{img}', 'failed', $5, 'ws_vet')`,
      [id, userId, model, provider, error],
    );
  };
  const mine = async (id: string) => ((await (await listJobs(as('/api/jobs?mine'))).json()) as { jobs: { id: string; twin: unknown }[] }).jobs.find((j) => j.id === id)!;
  const retry = (id: string, extra: object = { onTwin: true }) => create({ retryOf: id, ...extra });

  test('offers its enabled fal twin with that run’s price, and runs it there once, as a retry booked on fal', async () => {
    await only(['seedance-1.0-pro', 'seedance-1.0-pro-byteplus']);
    await failed('rp-1', REAL_PERSON);
    expect((await mine('rp-1')).twin).toEqual({ modelId: 'seedance-1.0-pro', label: 'Seedance 1.0 Pro', provider: 'fal', estimateUsd: '0.6200' }); // 5 s at $0.124
    const res = await retry('rp-1');
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await pool.query('select model, provider, retry_of, prompt from jobs where id = $1', [id])).rows[0]).toEqual({ model: 'seedance-1.0-pro', provider: 'fal', retry_of: 'rp-1', prompt: 'My own prompt.' });
    expect((await pool.query(`select usd::text as usd from cost_entries where job_id = $1 and kind = 'estimate'`, [id])).rows[0].usd).toBe('0.6200');
    expect((await mine('rp-1')).twin).toBeNull(); // retried now
    expect((await retry('rp-1')).status).toBe(409);
  });

  test('offers the best-scoring video model off BytePlus for a real person (owner 2026-12-09), and refuses a retry once the suggestion changed', async () => {
    const ids = ['seedance-1.0-pro', 'kling-o3-pro', 'seedance-2.0-mini-byteplus'];
    const before = (await pool.query('select id, pass_seed_passes, pass_seed_total from model_configs where id = any($1)', [ids])).rows;
    try {
      await pool.query(`update model_configs set pass_seed_passes = 9, pass_seed_total = 10 where id in ('kling-o3-pro', 'seedance-2.0-mini-byteplus')`);
      await pool.query(`update model_configs set pass_seed_passes = 1, pass_seed_total = 10 where id = 'seedance-1.0-pro'`);
      await only(['seedance-1.0-pro', 'seedance-1.0-pro-byteplus', 'kling-o3-pro', 'seedance-2.0-mini-byteplus']);
      await failed('rp-20', REAL_PERSON);
      // Kling outscores the fal twin; the BytePlus row scores as high but refuses real people too.
      expect((await mine('rp-20')).twin).toMatchObject({ modelId: 'kling-o3-pro', provider: 'fal' });
      expect((await retry('rp-20', { onTwin: true, twinModel: 'seedance-1.0-pro' })).status).toBe(409); // the button showed another model
      expect((await retry('rp-20', { twinModel: 'kling-o3-pro' })).status).toBe(400); // only with onTwin
      expect((await retry('rp-20', { maxUsd: 100 })).status).toBe(400); // a shown price goes with onTwin or rerunOf
      expect((await retry('rp-20', { onTwin: true, twinModel: 'kling-o3-pro', maxUsd: 0.01 })).status).toBe(409); // dearer than the price shown
      const res = await retry('rp-20', { onTwin: true, twinModel: 'kling-o3-pro', maxUsd: 100 });
      expect(res.status).toBe(201);
      expect((await pool.query('select model, provider from jobs where retry_of = $1', ['rp-20'])).rows[0]).toEqual({ model: 'kling-o3-pro', provider: 'fal' });
    } finally {
      for (const r of before) await pool.query('update model_configs set pass_seed_passes = $2, pass_seed_total = $3 where id = $1', [r.id, r.pass_seed_passes, r.pass_seed_total]);
    }
  });

  test('has no twin to offer when the twin is off, and refuses the twin run for any other failure', async () => {
    await only(['seedance-1.0-pro-byteplus']);
    await failed('rp-2', REAL_PERSON);
    expect((await mine('rp-2')).twin).toBeNull();
    expect((await retry('rp-2')).status).toBe(409);

    await only(['seedance-1.0-pro', 'seedance-1.0-pro-byteplus']);
    await failed('rp-3', 'BytePlus: InputImageSensitiveContentDetected.Violence');
    await failed('rp-4', 'the provider timed out');
    for (const id of ['rp-3', 'rp-4']) {
      expect((await mine(id)).twin, id).toBeNull();
      expect((await retry(id)).status, id).toBe(409);
    }
    expect((await create({ assetIds: ['img'], modelId: 'seedance-1.0-pro', onTwin: true })).status).toBe(400); // only a retry has a twin run
    expect((await retry('rp-4', { onTwin: 'yes' })).status).toBe(400);
  });

  test('keeps the plain retry on the same model for a job that was not refused, as before', async () => {
    await failed('rp-5', 'the provider timed out');
    const res = await retry('rp-5', {});
    expect(res.status).toBe(201);
    expect((await pool.query('select model, provider from jobs where retry_of = $1', ['rp-5'])).rows[0]).toEqual({ model: 'seedance-1.0-pro-byteplus', provider: 'byteplus' });
  });
});

describe('a pair that acts as one model (migration 0078)', () => {
  type Listed = { noPeople: boolean; id: string; provider: string; durationsSec: number[]; estimateUsd: string; audioEstimateUsd: string | null; supported: boolean; videoRefs: unknown; audioClips: unknown };
  const listed = async (query: string) => ((await (await videoModels(as(`/api/models?${query}`))).json()) as { models: Listed[] }).models;
  const run = (durationSec: number) => create({ assetIds: ['img'], modelId: 'seedance-2.5-byteplus', presetId: 'gentle-push-in', ratio: '9:16', durationSec });
  const booked = async (res: Response) => {
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    return (await pool.query(`select j.model, j.provider, c.usd::text as usd from jobs j join cost_entries c on c.job_id = j.id and c.kind = 'estimate' where j.id = $1`, [id])).rows[0];
  };

  test('marks a model that refuses photos with a real person (Seedance 2.x on BytePlus), and not Seedance 1.0 or a pair that runs on fal', async () => {
    const marks = async (more = '') => Object.fromEntries((await listed(`ratio=9:16&durationSec=5${more}`)).map((m) => [m.id, m.noPeople]));
    await only(['seedance-2.0-byteplus', 'seedance-1.0-pro-byteplus', 'kling-o3-pro']);
    expect(await marks()).toEqual({ 'seedance-2.0-byteplus': true, 'seedance-1.0-pro-byteplus': false, 'kling-o3-pro': false });
    // A pair follows the row that would run: BytePlus takes no reference audio, so that Run goes to the fal row.
    await only(['seedance-2.5-byteplus', 'seedance-2.5-reference']);
    expect(await marks()).toEqual({ 'seedance-2.5-byteplus': true });
    expect(await marks('&images=1&audioClips=1')).toEqual({ 'seedance-2.5-byteplus': false });
  });

  test('lists Seedance 2.5 once, with the fal row’s reference video and audio clips, priced as the row that would run', async () => {
    await only(['seedance-2.5-byteplus', 'seedance-2.5-reference']);
    const [short] = await listed('ratio=9:16&durationSec=8');
    expect(short).toMatchObject({ id: 'seedance-2.5-byteplus', provider: 'byteplus', estimateUsd: '1.8496', supported: true }); // 8 s at $0.2312
    expect(short!.durationsSec.at(-1)).toBe(30);
    expect(short!.videoRefs).not.toBeNull();
    expect(short!.audioClips).not.toBeNull();
    // The canaries of 2026-11-08: BytePlus makes 30 s, and sound at the row's price.
    expect(await listed('ratio=9:16&durationSec=20')).toEqual([expect.objectContaining({ id: 'seedance-2.5-byteplus', provider: 'byteplus', estimateUsd: '4.6240', audioEstimateUsd: '4.6240', supported: true })]);
    expect((await listed('feature=marketing&ratio=9:16&durationSec=8')).map((m) => m.id)).toEqual(['seedance-2.5-byteplus']);
  });

  test('runs what BytePlus makes on BytePlus, sound included, and a length it does not make on the fal twin, refused while the twin is off', async () => {
    await only(['seedance-2.5-byteplus', 'seedance-2.5-reference']);
    expect(await booked(await run(8))).toEqual({ model: 'seedance-2.5-byteplus', provider: 'byteplus', usd: '1.8496' });
    expect(await booked(await run(20))).toEqual({ model: 'seedance-2.5-byteplus', provider: 'byteplus', usd: '4.6240' });
    expect(await booked(await create({ assetIds: ['img'], modelId: 'seedance-2.5-byteplus', presetId: 'gentle-push-in', ratio: '9:16', durationSec: 8, params: { audio: 'on' } }))).toEqual({ model: 'seedance-2.5-byteplus', provider: 'byteplus', usd: '1.8496' });
    // A BytePlus row that stopped at 15 s (as 0056 had it): a longer clip runs on fal, priced so in the picker.
    await pool.query(`update model_configs set durations_sec = array(select generate_series(4, 15)) where id = 'seedance-2.5-byteplus'`);
    try {
      expect((await listed('ratio=9:16&durationSec=20'))[0]).toMatchObject({ provider: 'fal', estimateUsd: '9.4600' }); // 20 s at $0.473
      expect(await booked(await run(20))).toEqual({ model: 'seedance-2.5-reference', provider: 'fal', usd: '9.4600' });
      await only(['seedance-2.5-byteplus']);
      expect((await listed('ratio=9:16&durationSec=8'))[0]!.durationsSec.at(-1)).toBe(15);
      expect((await run(20)).status).toBe(400);
    } finally {
      await pool.query(`update model_configs set durations_sec = array(select generate_series(4, 30)) where id = 'seedance-2.5-byteplus'`);
    }
  });

  test('reruns a succeeded job as a new Run would: on the row of the pair that makes it today, whichever row it ran on, and a twin retry keeps its row', async () => {
    await only(['seedance-2.5-byteplus', 'seedance-2.5-reference']);
    const succeeded = (id: string, model: string, retryOf: string | null = null) =>
      pool.query(
        `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, retry_of, workspace_id) values ($1, $2, 'team-unassigned', $3, 'fal', 'p', '9:16', 20, '{img}', 'succeeded', $4, 'ws_vet')`,
        [id, userId, model, retryOf],
      );
    const rerun = (id: string) => create({ rerunOf: id, maxUsd: 1000 });
    await succeeded('rr-1', 'seedance-2.5-reference'); // it ran on fal while BytePlus stopped at 15 s
    await pool.query(`insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, workspace_id) values ('rr-f', $1, 'team-unassigned', 'seedance-2.5-byteplus', 'byteplus', 'p', '9:16', 20, '{img}', 'failed', 'ws_vet')`, [userId]);
    await succeeded('rr-2', 'seedance-2.5-reference', 'rr-f');
    expect(await booked(await rerun('rr-1'))).toEqual({ model: 'seedance-2.5-byteplus', provider: 'byteplus', usd: '4.6240' }); // 20 s at BytePlus's $0.2312, as a new Run costs
    expect(await booked(await rerun('rr-2'))).toEqual({ model: 'seedance-2.5-reference', provider: 'fal', usd: '9.4600' }); // a twin retry is copied, not chosen again
    await pool.query(`update model_configs set durations_sec = array(select generate_series(4, 15)) where id = 'seedance-2.5-byteplus'`);
    try {
      expect(await booked(await rerun('rr-1'))).toEqual({ model: 'seedance-2.5-reference', provider: 'fal', usd: '9.4600' });
    } finally {
      await pool.query(`update model_configs set durations_sec = array(select generate_series(4, 30)) where id = 'seedance-2.5-byteplus'`);
    }
  });

  test('offers the twin of the job’s own feature to a job BytePlus refused for a real person', async () => {
    await only(['seedance-2.0-byteplus', 'seedance-2.0', 'seedance-2.0-reference']); // seedance-2.0 (fal) is a twin for Create Video only
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, error, feature, workspace_id) values ('rp-m', $1, 'team-unassigned', 'seedance-2.0-byteplus', 'byteplus', 'p', '9:16', 5, '{img}', 'failed', $2, 'marketing', 'ws_vet')`,
      [userId, REAL_PERSON],
    );
    const jobs = ((await (await listJobs(as('/api/jobs?mine'))).json()) as { jobs: { id: string; twin: { label: string } | null }[] }).jobs;
    expect(jobs.find((j) => j.id === 'rp-m')!.twin).toMatchObject({ label: 'Seedance 2.0 Reference' });
  });

  test('re-runs on the fal twin a clip whose sound BytePlus blocked, with the sound still on', async () => {
    await only(['seedance-2.0-byteplus', 'seedance-2.0-reference']);
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, error, params, workspace_id) values ('oa-1', $1, 'team-unassigned', 'seedance-2.0-byteplus', 'byteplus', 'p', '9:16', 5, '{img}', 'failed', $2, '{"audio":"on"}', 'ws_vet')`,
      [userId, 'byteplus status: OutputAudioSensitiveContentDetected.PolicyViolation: The request failed because the output audio may be related to copyright restrictions. Request id: 0217'],
    );
    const jobs = ((await (await listJobs(as('/api/jobs?mine'))).json()) as { jobs: { id: string; failureReason: string | null; twin: { label: string; estimateUsd: string } | null }[] }).jobs;
    expect(jobs.find((j) => j.id === 'oa-1')).toMatchObject({ failureReason: 'output_audio', twin: { label: 'Seedance 2.0 Reference', estimateUsd: '1.5120' } }); // 5 s at fal's $0.3024 with sound
    expect((await create({ retryOf: 'oa-1', onTwin: true })).status).toBe(201);
    expect((await pool.query(`select model, params->>'audio' as audio from jobs where retry_of = 'oa-1'`)).rows[0]).toEqual({ model: 'seedance-2.0-reference', audio: 'on' });
  });
});

describe('a pair priced for what the form adds (review of #342)', () => {
  const first = async (query: string) => ((await (await videoModels(as(`/api/models?${query}`))).json()) as { models: { id: string; provider: string; estimateUsd: string; supported: boolean; endFrame: boolean; pairIds: string[] }[] }).models[0]!;

  test('prices an end frame or audio clips at the fal row they move the job to, and is unsupported only for a ratio or length no row makes', async () => {
    await only(['seedance-2.5-byteplus', 'seedance-2.5-image', 'seedance-2.5-reference']);
    expect(await first('ratio=9:16&durationSec=8')).toMatchObject({ provider: 'byteplus', estimateUsd: '1.8496', endFrame: true, pairIds: ['seedance-2.5-byteplus', 'seedance-2.5-reference', 'seedance-2.5-image'] });
    expect(await first('ratio=9:16&durationSec=8&endFrame=1')).toMatchObject({ provider: 'fal', estimateUsd: '3.7840', supported: true }); // the image row takes the end frame
    expect(await first('ratio=9:16&durationSec=8&audioClips=1')).toMatchObject({ provider: 'fal', estimateUsd: '3.7840', supported: true }); // the reference row takes audio
    // The image row takes one image: with three, no row takes the end frame (servingRow would refuse it), so no slot is offered and BytePlus prices the job.
    expect(await first('ratio=9:16&durationSec=8&images=3&endFrame=1')).toMatchObject({ provider: 'byteplus', estimateUsd: '1.8496', endFrame: false, supported: true });
    expect(await first('ratio=9:16&durationSec=8&images=1&endFrame=1')).toMatchObject({ provider: 'fal', endFrame: true });
    expect(await first('ratio=16:9&durationSec=8')).toMatchObject({ endFrame: false }); // the image row makes 9:16 and 1:1 only
    await only(['seedance-2.5-byteplus', 'seedance-2.5-image']);
    // No row takes an end frame at 16:9 (the image row has none), so the entry stays on BytePlus, offers no end frame slot, and still makes the clip.
    expect(await first('ratio=16:9&durationSec=8&endFrame=1')).toMatchObject({ provider: 'byteplus', endFrame: false, supported: true });
    expect(await first('ratio=16:9&durationSec=40')).toMatchObject({ supported: false }); // no row makes 40 s
    expect((await videoModels(as('/api/models?ratio=9:16&durationSec=8&audioClips=x'))).status).toBe(400);
    expect((await videoModels(as('/api/models?ratio=9:16&durationSec=8&images=-1'))).status).toBe(400);
  });

  test('re-runs a refused job on the twin that can make it, the reference row before the image row', async () => {
    await only(['seedance-2.5-byteplus', 'seedance-2.5-image', 'seedance-2.5-reference']);
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, error, workspace_id) values ('rp-16', $1, 'team-unassigned', 'seedance-2.5-byteplus', 'byteplus', 'p', '16:9', 8, '{img}', 'failed', $2, 'ws_vet')`,
      [userId, REAL_PERSON],
    );
    const jobs = ((await (await listJobs(as('/api/jobs?mine'))).json()) as { jobs: { id: string; twin: { label: string; estimateUsd: string } | null }[] }).jobs;
    expect(jobs.find((j) => j.id === 'rp-16')!.twin).toEqual({ modelId: 'seedance-2.5-reference', label: 'Seedance 2.5 Reference', provider: 'fal', estimateUsd: '3.7840' });
    const res = await create({ retryOf: 'rp-16', onTwin: true });
    expect(res.status).toBe(201);
    expect((await pool.query(`select model from jobs where retry_of = 'rp-16'`)).rows[0].model).toBe('seedance-2.5-reference');
  });
});

describe('the price shown for a pair is the one a Run reserves', () => {
  interface Listed { id: string; estimateUsd: string; audioEstimateUsd: string | null; endFrame: boolean; audioClips: { max: number } | null }

  beforeAll(async () => {
    await pool.query(
      `insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, duration_ms, workspace_id)
       select v.id, $1, 'input', v.id, v.id, v.mime, 1, v.ms, 'ws_vet' from (values ('p2', 'image/png', null), ('p3', 'image/png', null), ('end', 'image/png', null), ('clip', 'audio/mpeg', 5000)) as v (id, mime, ms)`,
      [userId],
    );
  });

  /** One Run of Create Video as CreateForm asks its price and sends it: what the form holds is in the query, and the job leaves out what the listed model does not take. */
  async function shownAndReserved(held: { images: string[]; clip: boolean; end: boolean; audio: boolean }) {
    const query = `feature=video&ratio=9:16&durationSec=8&images=${held.images.length}&imageIds=${held.images.join(',')}${held.end ? '&endFrame=1' : ''}${held.clip ? '&audioClips=1' : ''}`;
    const m = ((await (await videoModels(as(`/api/models?${query}`))).json()) as { models: Listed[] }).models[0]!;
    const audioOn = held.audio && m.audioEstimateUsd !== null;
    const sent = { audio: audioOn ? 'on' : 'off', ...(held.end && m.endFrame && { endAssetId: 'end' }), ...(held.clip && m.audioClips && { audioAssetIds: 'clip' }) };
    const res = await create({ assetIds: held.images, modelId: m.id, prompt: 'A mug turns on a table.', enhance: false, ratio: '9:16', durationSec: 8, params: sent });
    const { id, error } = (await res.json()) as { id?: string; error?: string };
    const reserved = id && (await pool.query('select sum(usd)::text as usd from cost_entries where job_id = $1', [id])).rows[0].usd;
    return { sent, shown: audioOn ? m.audioEstimateUsd : m.estimateUsd, reserved: reserved ?? error };
  }

  test('Seedance 2.0 with an audio clip and a held end frame its reference row does not take shows the reference row’s price', async () => {
    await only(['seedance-2.0-byteplus', 'seedance-2.0-reference']);
    expect(await shownAndReserved({ images: ['img'], clip: true, end: true, audio: false })).toEqual({ sent: { audio: 'off', audioAssetIds: 'clip' }, shown: '2.4192', reserved: '2.4192' });
  });

  test('a model that takes both on one row keeps both', async () => {
    await only(['minimax-h3-max-reference']);
    const r = await shownAndReserved({ images: ['img'], clip: true, end: true, audio: false });
    expect(Object.keys(r.sent)).toEqual(['audio', 'endAssetId', 'audioAssetIds']);
    expect(r.shown).toBe(r.reserved);
  });

  // Two or all three rows of a pair on: byteplus alone takes no end frame and no audio, the image row the end frame, the reference row the audio clips.
  test.each([
    { rows: ['seedance-2.0-byteplus', 'seedance-2.0'] },
    { rows: ['seedance-2.0-byteplus', 'seedance-2.0', 'seedance-2.0-reference'] },
    { rows: ['seedance-2.5-byteplus', 'seedance-2.5-image', 'seedance-2.5-reference'] },
  ])('an audio clip and an end frame held together, with $rows on', async ({ rows }) => {
    await only(rows);
    for (const images of [['img'], ['img', 'p2', 'p3']])
      for (const audio of [false, true]) {
        const r = await shownAndReserved({ images, clip: true, end: true, audio });
        expect(r.shown).toBe(r.reserved);
        // The clips win where the pair takes both on different rows: the job runs with them and without the end frame.
        expect(Object.keys(r.sent)).toEqual(rows.length === 3 ? ['audio', 'audioAssetIds'] : images.length === 1 ? ['audio', 'endAssetId'] : ['audio']);
      }
  });
});
