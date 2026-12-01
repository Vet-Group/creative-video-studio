// The Run caps against a disposable database (needs the compose Postgres: `pnpm services:up`). The clock is the `at` argument; nothing sleeps.
import { bookLlm, bookShared, lateBill, release, reserve, withTransaction } from '@cvs/core/ledger';
import { checkCaps, dailyClips, memberUsage } from '@cvs/core/limits';
import { createPool } from '@cvs/db/client';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const testDb = await createTestDatabase();
const pool = createPool(testDb.url);

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

let seq = 0;
const next = (prefix: string) => `${prefix}${++seq}`;
const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  await pool.query(`insert into teams (id, name) values ('team-b', 'Team B')`);
});

async function member(): Promise<string> {
  const id = next('user');
  await pool.query(`insert into users (id, email, name) values ($1, $1 || '@example.test', $1)`, [id]);
  return id;
}

async function newJob(userId: string, createdAt: string, o: { status?: string; estimate?: string } = {}): Promise<string> {
  const id = next('job');
  await pool.query(
    `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, created_at, workspace_id)
     values ($1, $2, 'team-b', 'kling-o3-pro', 'fal', 'p', '9:16', 5, '{}', $3, 'ws_vet')`,
    [id, userId, createdAt],
  );
  if (o.estimate) await withTransaction(pool, (tx) => reserve(tx, id, o.estimate!));
  if (o.status) await pool.query('update jobs set status = $2 where id = $1', [id, o.status]);
  return id;
}

async function setCaps(monthlyUsd: string, dailyClips = 5) {
  await pool.query('update settings set monthly_cap_usd = $1, member_daily_clip_cap = $2', [monthlyUsd, dailyClips]);
}

describe('daily clips per Member (ICT day)', () => {
  test('the day ends at 00:00 ICT: 5 clips at 23:59 block until the next minute', async () => {
    const u = await member();
    for (let i = 0; i < 5; i++) await newJob(u, '2026-10-31T16:59:00Z'); // 23:59 ICT on 2026-10-31
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T16:59:59Z'))).toBe('daily_clips');
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T17:00:00Z'))).toBeNull(); // 00:00 ICT on 2026-11-01
  });

  test('the day starts at 00:00 ICT: a clip a second before midnight is yesterday', async () => {
    const u = await member();
    await newJob(u, '2026-10-30T16:59:59Z'); // 23:59:59 ICT on 2026-10-30
    for (let i = 0; i < 4; i++) await newJob(u, '2026-10-30T17:00:00Z'); // 00:00 ICT on 2026-10-31
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T05:00:00Z'))).toBeNull(); // 4 today
    await newJob(u, '2026-10-31T01:00:00Z');
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T05:00:00Z'))).toBe('daily_clips');
  });

  test('reads the day through the (user_id, created_at) index, not every job the Member ever ran (the tray asks on every poll)', async () => {
    const u = await member();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off'); // this file's few jobs would be read whole anyway: the question is whether the index can bound the day
      let plan = '';
      // The statement dailyClips sends, explained instead of run.
      await dailyClips({ query: async (text, values) => { const r = await client.query(`explain (format json) ${text}`, values); plan = JSON.stringify(r.rows); return r; } }, u);
      expect(plan).toMatch(/"Index Cond":"[^"]*created_at/);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  test('counts only the Member own clips, and frees the slot of a failed job that cost nothing', async () => {
    const u = await member();
    const other = await member();
    const jobs: string[] = [];
    for (let i = 0; i < 4; i++) jobs.push(await newJob(u, '2026-10-31T05:00:00Z', { estimate: '1.0000' }));
    for (let i = 0; i < 5; i++) await newJob(other, '2026-10-31T05:00:00Z');
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T06:00:00Z'))).toBeNull();
    await newJob(u, '2026-10-31T05:00:00Z', { estimate: '1.0000', status: 'timed_out' }); // timed_out still counts
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T06:00:00Z'))).toBe('daily_clips');
    await pool.query(`update jobs set status = 'failed' where id = $1`, [jobs[0]]);
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T06:00:00Z'))).toBe('daily_clips'); // failed, but its estimate is still booked
    await pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, provider, model, is_final, workspace_id) select 'release', -usd, month, day, user_id, team_id, job_id, provider, model, true, workspace_id from cost_entries where job_id = $1`,
      [jobs[0]],
    );
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T06:00:00Z'))).toBeNull(); // failed and total 0: the slot is back
  });

  test('a storyboard’s seamless video counts one clip per scene (its stills), as the render of the same board would', async () => {
    const u = await member();
    await newJob(u, '2026-10-31T05:00:00Z');
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, created_at, workspace_id)
       values ($1, $2, 'team-b', 'kling-4.0-seamless', 'fal', 'a\nb\nc\nd', '9:16', 12, '{s1,s2,s3,s4}', '2026-10-31T05:00:00Z', 'ws_vet')`,
      [next('job'), u],
    );
    // 1 + 4 reaches the cap of 5; counted as one job it would be 2.
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-31T06:00:00Z'))).toBe('daily_clips');
    expect((await memberUsage(pool, u, at('2026-10-31T06:00:00Z'))).clips).toEqual({ used: 5, cap: 5 });
  });

  test('a failed, released job gets its slot back even with an Enhance cost on it', async () => {
    const u = await member();
    const jobs: string[] = [];
    for (let i = 0; i < 5; i++) jobs.push(await newJob(u, '2026-10-30T05:00:00Z', { estimate: '1.0000', status: 'running' }));
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-30T06:00:00Z'))).toBe('daily_clips');
    expect(await bookLlm(pool, { enhance: jobs[0]! }, { costUsd: 0.0004, provider: 'fal', model: 'm' })).toBe(true);
    expect(await release(pool, jobs[0]!, 'provider refused')).toBe(true);
    expect(await checkCaps(pool, u, '1.0000', at('2026-10-30T06:00:00Z'))).toBeNull();
  });
});

describe('monthly USD (ICT month)', () => {
  test('refuses an estimate that pushes the month over the cap, counting reservations, and allows exactly the cap', async () => {
    await setCaps('200');
    const u = await member();
    await newJob(u, '2027-03-15T05:00:00Z', { estimate: '199.5000', status: 'running' }); // a running job's reservation
    expect(await checkCaps(pool, u, '0.5001', at('2027-03-20T00:00:00Z'))).toBe('monthly_usd');
    expect(await checkCaps(pool, u, '0.5000', at('2027-03-20T00:00:00Z'))).toBeNull();
  });

  test('the month ends at 00:00 ICT: spend of August does not count in September', async () => {
    await setCaps('200');
    const u = await member();
    await newJob(u, '2027-08-15T05:00:00Z', { estimate: '199.5000', status: 'running' }); // its own reserve, in its own month
    expect(await checkCaps(pool, u, '1.0000', at('2027-08-31T16:59:59Z'))).toBe('monthly_usd'); // 23:59:59 ICT on 2027-08-31
    expect(await checkCaps(pool, u, '1.0000', at('2027-08-31T17:00:00Z'))).toBeNull(); // 00:00 ICT on 2027-09-01
  });

  test('a late bill written next month stays in the month of the Run', async () => {
    const u = await member();
    const id = await newJob(u, '2027-05-31T16:59:00Z', { estimate: '2.0000', status: 'timed_out' }); // 23:59 ICT on 2027-05-31
    expect(await lateBill(pool, id, 3.5)).toBe(true); // written now, long after
    expect((await pool.query(`select month, sum(usd)::text as usd from cost_entries where job_id = $1 group by month`, [id])).rows).toEqual([{ month: '2027-05', usd: '3.5000' }]);
    expect(await checkCaps(pool, u, '196.5000', at('2027-05-31T10:00:00Z'))).toBeNull(); // 3.5 + 196.5 = 200
    expect(await checkCaps(pool, u, '196.5001', at('2027-05-31T10:00:00Z'))).toBe('monthly_usd');
    expect(await checkCaps(pool, u, '200.0000', at('2027-06-02T00:00:00Z'))).toBeNull(); // nothing booked in June
  });

  test('sums 1,000 random entries exactly, against a BigInt reference in 1/10000 USD', async () => {
    let state = 12345;
    const rand = (n: number) => (state = (state * 1103515245 + 12345) % 2 ** 31) % n;
    let units = 0n;
    for (let i = 0; i < 1000; i++) {
      const u = rand(120_000_000) - 30_000_000; // -3000.0000 .. 9000.0000
      units += BigInt(u);
      const usd = `${u < 0 ? '-' : ''}${Math.floor(Math.abs(u) / 10_000)}.${String(Math.abs(u) % 10_000).padStart(4, '0')}`;
      await bookShared(pool, u < 0 || i % 2 ? { kind: 'manual_adjustment', usd, month: '2030-01', ref: `rand-${i}`, note: 'test' } : { kind: 'bakeoff', usd, month: '2030-01', provider: 'fal', ref: `rand-${i}` });
    }
    const text = (n: bigint) => `${n < 0n ? '-' : ''}${(n < 0n ? -n : n) / 10_000n}.${String((n < 0n ? -n : n) % 10_000n).padStart(4, '0')}`;
    const sum = text(units);
    expect((await pool.query(`select sum(usd)::text as usd from cost_entries where month = '2030-01'`)).rows[0].usd).toBe(sum);

    const u = await member();
    await setCaps(sum);
    expect(await checkCaps(pool, u, '0', at('2030-01-15T00:00:00Z'))).toBeNull();
    expect(await checkCaps(pool, u, '0.0001', at('2030-01-15T00:00:00Z'))).toBe('monthly_usd');
    await setCaps(text(units - 1n));
    expect(await checkCaps(pool, u, '0', at('2030-01-15T00:00:00Z'))).toBe('monthly_usd');
    await setCaps('200');
  }, 30_000); // 1,000 sequential inserts take about 4 s alone, more when other suites share the machine
});

describe('image and apps features', () => {
  async function featureJob(userId: string, feature: string, createdAt: string, estimate: string): Promise<string> {
    const id = next('job');
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, created_at, feature, workspace_id)
       values ($1, $2, 'team-b', 'kling-o3-pro', 'fal', 'p', '1:1', 5, '{}', $3, $4, 'ws_vet')`,
      [id, userId, createdAt, feature],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, estimate));
    return id;
  }
  async function setFeatureCaps(month: string, memberDay: string, memberMonth: string) {
    await pool.query('update settings set features_monthly_cap_usd = $1, member_daily_usd_cap = $2, member_monthly_usd_cap = $3', [month, memberDay, memberMonth]);
  }

  test('a member is refused once the ICT day reaches the daily USD cap, and the next ICT day starts fresh', async () => {
    await setFeatureCaps('260', '10', '50');
    const u = await member();
    await featureJob(u, 'image', '2031-01-10T03:00:00Z', '9.8500');
    expect(await checkCaps(pool, u, '0.1500', at('2031-01-10T16:59:59Z'), 'image')).toBeNull(); // 9.85 + 0.15 = 10
    expect(await checkCaps(pool, u, '0.1501', at('2031-01-10T16:59:59Z'), 'try_on')).toBe('member_daily_usd');
    expect(await checkCaps(pool, u, '0.1501', at('2031-01-10T17:00:00Z'), 'try_on')).toBeNull(); // 00:00 ICT on 2031-01-11
  });

  test('a member is refused once the ICT month reaches the monthly USD cap', async () => {
    await setFeatureCaps('260', '10', '50');
    const u = await member();
    for (const day of ['02', '05', '08', '11', '14']) await featureJob(u, 'reframe', `2031-02-${day}T03:00:00Z`, '9.9000'); // 49.50 over 5 days
    expect(await checkCaps(pool, u, '0.5000', at('2031-02-20T03:00:00Z'), 'reframe')).toBeNull();
    expect(await checkCaps(pool, u, '0.5001', at('2031-02-20T03:00:00Z'), 'reframe')).toBe('member_monthly_usd');
    expect(await checkCaps(pool, u, '1.0000', at('2031-03-01T03:00:00Z'), 'reframe')).toBeNull(); // a new month
  });

  test('the image and apps month is shared by every member, and video spend does not count against it', async () => {
    await setFeatureCaps('20', '1000', '1000');
    const [a, b] = [await member(), await member()];
    await featureJob(a, 'image', '2031-04-03T03:00:00Z', '12.0000');
    await featureJob(b, 'face_swap', '2031-04-04T03:00:00Z', '7.0000');
    await newJob(a, '2031-04-04T03:00:00Z', { estimate: '150.0000' }); // a video job
    expect(await checkCaps(pool, b, '1.0000', at('2031-04-05T03:00:00Z'), 'image')).toBeNull(); // 19 + 1 = 20
    expect(await checkCaps(pool, b, '1.0001', at('2031-04-05T03:00:00Z'), 'image')).toBe('features_monthly_usd');
    await setFeatureCaps('260', '10', '50');
  });

  test('image and apps spend does not count against the video month or the daily clips', async () => {
    await setCaps('5', 1);
    const u = await member();
    await featureJob(u, 'image_upscale', '2031-05-03T03:00:00Z', '9.0000');
    expect(await checkCaps(pool, u, '5.0000', at('2031-05-03T04:00:00Z'))).toBeNull(); // the 9 USD of upscales are not video
    await newJob(u, '2031-05-03T03:30:00Z', { estimate: '1.0000' });
    expect(await checkCaps(pool, u, '1.0000', at('2031-05-03T04:00:00Z'))).toBe('daily_clips');
    await setCaps('200');
  });

  test('soft caps never refuse a Run, even past 100 %', async () => {
    await setFeatureCaps('100000', '100000', '100000');
    const u = await member();
    await featureJob(u, 'face_swap', '2031-06-03T03:00:00Z', '6.0000'); // soft cap 5
    expect(await checkCaps(pool, u, '1.0000', at('2031-06-20T03:00:00Z'), 'face_swap')).toBeNull();
    await setFeatureCaps('260', '10', '50');
  });

  test('one member\'s spend does not count against another member\'s day or month', async () => {
    await setFeatureCaps('260', '10', '50');
    const [a, b] = [await member(), await member()];
    await featureJob(a, 'image', '2031-08-03T03:00:00Z', '10.0000');
    expect(await checkCaps(pool, a, '0.0001', at('2031-08-03T04:00:00Z'), 'image')).toBe('member_daily_usd');
    expect(await checkCaps(pool, b, '10.0000', at('2031-08-03T04:00:00Z'), 'image')).toBeNull();
  });

  test('memberUsage shows the numbers checkCaps refuses on: under the caps, then at each one, on ICT day and month boundaries', async () => {
    await setCaps('200', 2);
    await setFeatureCaps('260', '10', '50');
    const u = await member();
    await newJob(u, '2031-10-09T17:30:00Z', { estimate: '1.0000' }); // 00:30 ICT on 10 October
    await featureJob(u, 'image', '2031-10-02T03:00:00Z', '40.0000');
    await featureJob(u, 'try_on', '2031-10-10T03:00:00Z', '6.5000');
    await newJob(await member(), '2031-10-10T03:00:00Z', { estimate: '1.0000' }); // someone else's clip
    const noon = at('2031-10-10T05:00:00Z');
    expect(await memberUsage(pool, u, noon)).toEqual({
      clips: { used: 1, cap: 2 },
      dayUsd: { used: '6.5000', cap: '10.0000' },
      monthUsd: { used: '46.5000', cap: '50.0000' },
      monthToDate: { usd: '47.5000', provisional: true }, // the video clip too, which no member cap counts
    });
    expect(await checkCaps(pool, u, '1.0000', noon)).toBeNull();
    expect(await checkCaps(pool, u, '3.5000', noon, 'image')).toBeNull(); // 6.5 + 3.5 = 10 of the day

    await newJob(u, '2031-10-10T04:00:00Z', { estimate: '1.0000' });
    await featureJob(u, 'image', '2031-10-10T04:00:00Z', '3.5000');
    expect(await memberUsage(pool, u, noon)).toEqual({
      clips: { used: 2, cap: 2 },
      dayUsd: { used: '10.0000', cap: '10.0000' },
      monthUsd: { used: '50.0000', cap: '50.0000' },
      monthToDate: { usd: '52.0000', provisional: true },
    });
    expect(await checkCaps(pool, u, '1.0000', noon)).toBe('daily_clips');
    expect(await checkCaps(pool, u, '0.0001', noon, 'image')).toBe('member_daily_usd');

    // 00:00 ICT on 11 October: the day starts fresh, the month does not; 1 November starts both.
    expect(await memberUsage(pool, u, at('2031-10-10T17:00:00Z'))).toMatchObject({ clips: { used: 0 }, dayUsd: { used: '0.0000' }, monthUsd: { used: '50.0000' } });
    expect(await memberUsage(pool, u, at('2031-10-31T17:00:00Z'))).toMatchObject({ dayUsd: { used: '0.0000' }, monthUsd: { used: '0.0000' } });
    await setCaps('200');
  });

  test('memberUsage counts an Admin like a Member: checkCaps has no exemption for the role', async () => {
    await setCaps('200', 1);
    await setFeatureCaps('260', '10', '50');
    const a = await member();
    await pool.query(`update users set role = 'admin' where id = $1`, [a]);
    await newJob(a, '2031-11-03T03:00:00Z', { estimate: '1.0000' });
    await featureJob(a, 'image', '2031-11-03T03:00:00Z', '10.0000');
    const t = at('2031-11-03T04:00:00Z');
    expect(await memberUsage(pool, a, t)).toEqual({ clips: { used: 1, cap: 1 }, dayUsd: { used: '10.0000', cap: '10.0000' }, monthUsd: { used: '10.0000', cap: '50.0000' }, monthToDate: { usd: '11.0000', provisional: true } });
    expect(await checkCaps(pool, a, '1.0000', t)).toBe('daily_clips');
    expect(await checkCaps(pool, a, '0.0001', t, 'image')).toBe('member_daily_usd');
    await setCaps('200');
  });

  test('shared ledger rows (no job) stay in the video month', async () => {
    await setFeatureCaps('5', '1000', '1000');
    await setCaps('1000');
    await bookShared(pool, { kind: 'bakeoff', usd: '50.0000', month: '2031-09', provider: 'fal', ref: 'shared-1' });
    const u = await member();
    expect(await checkCaps(pool, u, '5.0000', at('2031-09-10T03:00:00Z'), 'image')).toBeNull();
    await setCaps('50');
    expect(await checkCaps(pool, u, '0.0001', at('2031-09-10T03:00:00Z'))).toBe('monthly_usd');
    await setCaps('200');
    await setFeatureCaps('260', '10', '50');
  });
});

describe('LLM calls', () => {
  test('count toward no cap: not the company month, the daily clips, the member day or month, nor the image and apps month', async () => {
    await setCaps('10', 5);
    await pool.query('update settings set features_monthly_cap_usd = 10, member_daily_usd_cap = 10, member_monthly_usd_cap = 10');
    const u = await member();
    const llm = { provider: 'fal', model: 'm' };
    // A video job and an image job in May 2032, each with a large Enhance, and a job-less suggestion run.
    const video = await newJob(u, '2032-05-10T03:00:00Z', { estimate: '1.0000', status: 'running' });
    await bookLlm(pool, { enhance: video }, { costUsd: 500, ...llm });
    const image = next('job');
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, created_at, feature, workspace_id)
       values ($1, $2, 'team-b', 'kling-o3-pro', 'fal', 'p', '1:1', 5, '{}', '2032-05-10T03:00:00Z', 'image', 'ws_vet')`,
      [image, u],
    );
    expect(await withTransaction(pool, (tx) => reserve(tx, image, '1.0000'))).toBe(true);
    await bookLlm(pool, { enhance: image }, { costUsd: 500, ...llm });
    await pool.query(`insert into suggestion_runs (id, user_id, input, created_at, workspace_id) values ('limits-run', $1, '{}', '2032-05-10T03:00:00Z', 'ws_vet')`, [u]);
    await bookLlm(pool, { suggestion: 'limits-run' }, { costUsd: 500, ...llm });
    const when = at('2032-05-10T04:00:00Z');
    expect(await checkCaps(pool, u, '9.0000', when)).toBeNull(); // video month: 1 + 9 = 10
    expect(await checkCaps(pool, u, '9.0001', when)).toBe('monthly_usd');
    expect(await checkCaps(pool, u, '9.0000', when, 'image')).toBeNull(); // member day and month, image and apps month: 1 + 9 = 10
    expect(await checkCaps(pool, u, '9.0001', when, 'image')).toBe('member_daily_usd');
    const usage = await memberUsage(pool, u, when);
    expect([usage.clips.used, usage.dayUsd.used, usage.monthUsd.used]).toEqual([1, '1.0000', '1.0000']);
    expect(usage.monthToDate).toEqual({ usd: '1502.0000', provisional: true }); // the member's own total still shows every LLM call
    await setCaps('200');
    await pool.query('update settings set features_monthly_cap_usd = 260, member_daily_usd_cap = 10, member_monthly_usd_cap = 50');
  });

  test('a Smart Remake’s fal calls, booked as llm rows, are video spend that counts toward the company month and the member’s day and month, not the image and apps month', async () => {
    await setCaps('10', 5);
    await pool.query('update settings set features_monthly_cap_usd = 10, member_daily_usd_cap = 10, member_monthly_usd_cap = 10');
    const u = await member();
    await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, created_at, workspace_id) values ('limits-an', $1, 'team-b', 's', 'succeeded', '2032-06-10T03:00:00Z', 'ws_vet')`, [u]);
    await pool.query(
      `insert into remakes (id, user_id, team_id, analysis_id, shots, status, cost_usd, created_at, workspace_id) values ('limits-rm', $1, 'team-b', 'limits-an', '[1]', 'succeeded', 4, '2032-06-10T03:00:00Z', 'ws_vet')`,
      [u],
    );
    await bookLlm(pool, { remake: 'limits-rm', step: '1:video' }, { costUsd: 4, provider: 'fal', model: 'm' });
    const when = at('2032-06-10T04:00:00Z');
    expect(await checkCaps(pool, u, '6.0000', when)).toBeNull(); // video month: 4 + 6 = 10
    expect(await checkCaps(pool, u, '6.0001', when)).toBe('monthly_usd');
    expect(await checkCaps(pool, u, '6.0000', when, 'image')).toBeNull(); // member day: 4 + 6 = 10
    expect(await checkCaps(pool, u, '6.0001', when, 'image')).toBe('member_daily_usd');
    const usage = await memberUsage(pool, u, when);
    expect([usage.dayUsd.used, usage.monthUsd.used]).toEqual(['4.0000', '4.0000']);
    await pool.query('update settings set member_daily_usd_cap = 1, member_monthly_usd_cap = 1');
    expect(await checkCaps(pool, u, '6.0000', when)).toBeNull(); // a video job's caps are the clips and the company month only
    await pool.query('update settings set member_daily_usd_cap = 100, member_monthly_usd_cap = 100');
    expect(await checkCaps(pool, u, '10.0000', when, 'image')).toBeNull(); // the image and apps month: 0 + 10 = 10
    await setCaps('200');
    await pool.query('update settings set features_monthly_cap_usd = 260, member_daily_usd_cap = 10, member_monthly_usd_cap = 50');
  });

  test('a new Smart Remake counts what the open remakes have yet to book, in the ICT day and month they were made: the caller’s in their day and month, everyone’s in the company month', async () => {
    await setCaps('20', 5);
    await pool.query('update settings set member_daily_usd_cap = 10, member_monthly_usd_cap = 100');
    const [u, other] = [await member(), await member()];
    for (const [id, user] of [['limits-an-u', u], ['limits-an-o', other]]) {
      await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, created_at, workspace_id) values ($1, $2, 'team-b', 's', 'succeeded', '2032-07-10T03:00:00Z', 'ws_vet')`, [id, user]);
    }
    // u's open remake was admitted at $2.50 and has booked $1: $1.50 more to come. other's is from before migration 0116 (no estimate): its one shot
    // holds the longest a shot is billed, $2.00. u's open one from yesterday holds $1 in the month only, and a finished one from yesterday booked $5.
    await pool.query(
      `insert into remakes (id, user_id, team_id, analysis_id, shots, status, estimate_usd, cost_usd, created_at, workspace_id) values
         ('limits-rm-u', $1, 'team-b', 'limits-an-u', '[1, 2]', 'running', 2.5, 1, '2032-07-10T03:00:00Z', 'ws_vet'),
         ('limits-rm-o', $2, 'team-b', 'limits-an-o', '[1]', 'queued', null, null, '2032-07-10T03:00:00Z', 'ws_vet'),
         ('limits-rm-u1', $1, 'team-b', 'limits-an-u', '[1]', 'queued', 1, null, '2032-07-09T03:00:00Z', 'ws_vet'),
         ('limits-rm-u0', $1, 'team-b', 'limits-an-u', '[1]', 'succeeded', 5, 5, '2032-07-09T03:00:00Z', 'ws_vet')`,
      [u, other],
    );
    await bookLlm(pool, { remake: 'limits-rm-u', step: '1:video' }, { costUsd: 1, provider: 'fal', model: 'm' });
    await bookLlm(pool, { remake: 'limits-rm-u0', step: '1:video' }, { costUsd: 5, provider: 'fal', model: 'm' });
    const when = at('2032-07-10T04:00:00Z');
    expect(await checkCaps(pool, u, '7.5000', when, 'remake')).toBeNull(); // u's day: 1 booked + 1.5 held + 7.5 = 10
    expect(await checkCaps(pool, u, '7.5001', when, 'remake')).toBe('member_daily_usd');
    await pool.query('update settings set member_daily_usd_cap = 100, member_monthly_usd_cap = 12');
    expect(await checkCaps(pool, u, '3.5000', when, 'remake')).toBeNull(); // u's month: 5 + 1 booked + 1.5 + 1 held + 3.5 = 12
    expect(await checkCaps(pool, u, '3.5001', when, 'remake')).toBe('member_monthly_usd');
    await pool.query('update settings set member_monthly_usd_cap = 100');
    expect(await checkCaps(pool, u, '9.5000', when, 'remake')).toBeNull(); // company month: 6 booked + 1.5 + 2 + 1 held + 9.5 = 20
    expect(await checkCaps(pool, u, '9.5001', when, 'remake')).toBe('monthly_usd');
    expect(await memberUsage(pool, u, when)).toMatchObject({ dayUsd: { used: '2.5000' }, monthUsd: { used: '8.5000' } });
    for (let i = 0; i < 5; i++) await newJob(u, '2032-07-10T03:30:00Z');
    expect(await checkCaps(pool, u, '0.0000', when, 'remake')).toBe('daily_clips'); // the daily clips still hold a remake back, as before
    await setCaps('200');
    await pool.query('update settings set member_daily_usd_cap = 10, member_monthly_usd_cap = 50');
  });

  test('an open remake holds its own estimate in the member’s day: a short one under the cap leaves an image Run room, and its hold refuses one past it', async () => {
    await pool.query('update settings set member_daily_usd_cap = 10, member_monthly_usd_cap = 50');
    const u = await member();
    await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, created_at, workspace_id) values ('limits-an-s', $1, 'team-b', 's', 'succeeded', '2032-08-10T03:00:00Z', 'ws_vet')`, [u]);
    // Six 2 s shots: $2.40 admitted, where six shots at the longest would hold $12, past the whole $10 day.
    await pool.query(
      `insert into remakes (id, user_id, team_id, analysis_id, shots, status, estimate_usd, created_at, workspace_id) values ('limits-rm-s', $1, 'team-b', 'limits-an-s', '[1, 2, 3, 4, 5, 6]', 'running', 2.4, '2032-08-10T03:00:00Z', 'ws_vet')`,
      [u],
    );
    const when = at('2032-08-10T04:00:00Z');
    expect(await checkCaps(pool, u, '7.6000', when, 'image')).toBeNull(); // 2.4 held + 7.6 = 10
    expect(await checkCaps(pool, u, '7.6001', when, 'image')).toBe('member_daily_usd');
    expect((await memberUsage(pool, u, when)).dayUsd).toEqual({ used: '2.4000', cap: '10.0000' });
  });
});
