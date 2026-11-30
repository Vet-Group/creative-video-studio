import { randomUUID } from 'node:crypto';
import { createPool } from '@cvs/db/client';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { loadPicks, pickJobs, runCapped, summarize, truthOf, type Pick, type Result } from './qc-sample';

const pick = (jobId: string, feature: Pick['feature'], truth: Pick['truth'] = null): Pick => ({ jobId, feature, truth, fault: null, outputAssetId: `o-${jobId}` });

describe('truthOf', () => {
  it('reads a Pass as good, a Fail for a product change as bad, any other Fail as neither', () => {
    expect(truthOf('pass', null)).toBe('good');
    expect(['print_changed', 'off_colour', 'deformed'].map((f) => truthOf('fail', f))).toEqual(['bad', 'bad', 'bad']);
    expect(truthOf('fail', 'flicker')).toBeNull();
    expect(truthOf(null, null)).toBeNull();
  });
});

describe('pickJobs', () => {
  it('keeps every labelled job and fills each feature up to `per` unlabelled ones, without repeats', () => {
    const labelled = [pick('a', 'listing_set', 'bad'), pick('b', 'listing_set', 'good'), pick('x', 'listing_set', null)];
    const recent = [pick('a', 'listing_set'), pick('c', 'listing_set'), pick('d', 'listing_set'), pick('e', 'listing_set'), pick('f', 'try_on')];
    expect(pickJobs(labelled, recent, 2).map((p) => [p.jobId, p.truth])).toEqual([
      ['a', 'bad'],
      ['b', 'good'],
      ['c', null],
      ['d', null],
      ['f', null],
    ]);
  });
});

describe('runCapped', () => {
  it('starts no call once the summed cost reaches the cap', async () => {
    let calls = 0;
    const { results, spentUsd, stopped } = await runCapped(
      Array.from({ length: 10 }, (_, i) => i),
      async () => (calls++, { costUsd: 0.5 }),
      2,
      1,
    );
    expect(calls).toBe(4);
    expect(spentUsd).toBe(2);
    expect(stopped).toBe(true);
    expect(results.filter(Boolean)).toHaveLength(4);
  });

  it('counts an answer without a cost so the cap still holds, and runs everything under it', async () => {
    const { spentUsd, stopped } = await runCapped([1, 2, 3], async () => ({ costUsd: null }), 2, 2);
    expect(spentUsd).toBeCloseTo(0.015);
    expect(stopped).toBe(false);
  });
});

describe('summarize', () => {
  it('counts flags by label: false flags on Pass, catches on known-bad, unlabelled flags apart', () => {
    const r = (jobId: string, truth: Result['truth'], status: Result['status']): Result => ({ jobId, feature: 'listing_set', truth, status, costUsd: 0.001 });
    const [s] = summarize([r('1', 'bad', 'flagged'), r('2', 'bad', 'ok'), r('3', 'good', 'flagged'), r('4', 'good', 'ok'), r('5', null, 'flagged'), r('6', null, 'error'), r('7', null, 'skipped')]);
    expect(s).toEqual({
      feature: 'listing_set',
      checked: 5,
      flagged: 3,
      errors: 1,
      skipped: 1,
      unlabelled: { checked: 1, flagged: 1 },
      pass: { checked: 2, falseFlags: 1 },
      bad: { checked: 2, caught: 1, catchRate: 0.5 },
    });
  });
});

describe('loadPicks', async () => {
  const testDb = await createTestDatabase();
  const pool = createPool(testDb.url, 2);
  afterAll(async () => {
    await pool.end();
    await testDb.drop();
  });

  it("picks the company's real succeeded results the worker would check: labelled ones, then the newest unlabelled ones", async () => {
    await pool.query(`insert into users (id, email, name) values ('u1', 'u1@example.test', 'u1')`);
    await pool.query(`insert into workspaces (id, name) values ('ws_partner', 'Partner Co')`);
    const model = (await pool.query(`select id from model_configs limit 1`)).rows[0].id;
    const asset = async () => {
      const id = randomUUID();
      await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'p.png', 'image/png', 1, 'ws_vet')`, [id, `assets/${id}`]);
      return id;
    };
    let minute = 0;
    const job = async (feature: string, o: { isMock?: boolean; workspace?: string; status?: string; verdict?: [string, string | null] } = {}) => {
      const id = randomUUID();
      await pool.query(
        `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, is_mock, workspace_id, status, output_asset_id, created_at)
         values ($1, 'u1', 'team-unassigned', $2, $3, 'mock', 'p', '3:4', 0, '{}', $4, $5, $6, $7, $8, now() + make_interval(mins => $9))`,
        [id, feature, model, [await asset()], o.isMock ?? false, o.workspace ?? 'ws_vet', o.status ?? 'succeeded', await asset(), minute++],
      );
      if (o.verdict) await pool.query(`insert into verdicts (id, job_id, verdict, fault, marked_by) values ($1, $2, $3, $4, 'u1')`, [randomUUID(), id, ...o.verdict]);
      return id;
    };
    const bad = await job('listing_set', { verdict: ['fail', 'print_changed'] });
    const good = await job('listing_set', { verdict: ['pass', null] });
    await job('listing_set', { verdict: ['fail', 'flicker'] });
    await job('listing_set', { isMock: true });
    await job('listing_set', { workspace: 'ws_partner' });
    await job('listing_set', { status: 'failed' });
    await job('image'); // no shelf photo
    await job('video');
    await job('listing_set'); // the oldest unlabelled one, over `per`
    const newer = [await job('listing_set'), await job('listing_set')];

    const { picks, targets } = await loadPicks(pool, 2);
    expect(picks.map((p) => [p.jobId, p.truth])).toEqual([
      [good, 'good'],
      [bad, 'bad'],
      [newer[1], null],
      [newer[0], null],
    ]);
    expect(targets.get(bad)?.input.feature).toBe('listing_set');
  });
});
