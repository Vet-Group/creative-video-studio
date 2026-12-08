// The cost ledger functions against a disposable database (needs the compose Postgres: `pnpm services:up`).
import { setTimeout } from 'node:timers/promises';
import { bookInvoice, bookLlm, bookShared, CANCELED_ERROR, cancelQueued, close24h, lateBill, reassignStore, release, reserve, settle, withTransaction } from '@cvs/core/ledger';
import type { LedgerPool } from '@cvs/core/ledger';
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

beforeAll(async () => {
  await pool.query(`insert into users (id, email, name) values ('u1', 'u1@example.test', 'u1')`);
  await pool.query(`insert into teams (id, name) values ('team-b', 'Team B')`);
  await pool.query(`insert into stores (id, name, code, workspace_id) values ('store-a', 'Store A', 'A', 'ws_vet'), ('store-b', 'Store B', 'B', 'ws_vet')`);
});

type JobOpts = { status?: string; storeId?: string | null; isMock?: boolean; createdAt?: string; provider?: string; finishedAt?: string };
async function newJob(o: JobOpts = {}): Promise<string> {
  const id = next('job');
  await pool.query(
    `insert into jobs (id, user_id, team_id, store_id, model, provider, prompt, aspect, duration_s, input_asset_ids, status, is_mock, created_at, finished_at, workspace_id)
     values ($1, 'u1', 'team-b', $2, 'kling-o3-pro', $3, 'p', '9:16', 5, '{}', $4, $5, coalesce($6::timestamptz, now()), $7, 'ws_vet')`,
    [id, o.storeId ?? null, o.provider ?? 'fal', o.status ?? 'queued', o.isMock ?? false, o.createdAt ?? null, o.finishedAt ?? null],
  );
  return id;
}

/** A queued job with its estimate booked, moved on to `status`. */
async function reservedJob(estimate: string, o: JobOpts = {}): Promise<string> {
  const id = await newJob({ ...o, status: 'queued' });
  expect(await withTransaction(pool, (tx) => reserve(tx, id, estimate))).toBe(true);
  if (o.status && o.status !== 'queued') await pool.query('update jobs set status = $2 where id = $1', [id, o.status]);
  return id;
}

async function asset(): Promise<string> {
  const id = next('asset');
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'output', $1, 'v.mp4', 'video/mp4', 1, 'ws_vet')`, [id]);
  return id;
}

const total = async (jobId: string) => (await pool.query(`select usd::text, is_final from job_costs where job_id = $1`, [jobId])).rows[0];
const rowsOf = async (jobId: string) => (await pool.query(`select kind, usd::text as usd, store_id, is_final from cost_entries where job_id = $1 order by id`, [jobId])).rows;
const statusOf = async (jobId: string) => (await pool.query('select status from jobs where id = $1', [jobId])).rows[0].status;

describe('reserve', () => {
  test('books the estimate for a queued job, once', async () => {
    const id = await newJob();
    expect(await withTransaction(pool, (tx) => reserve(tx, id, '1.2500'))).toBe(true);
    expect(await withTransaction(pool, (tx) => reserve(tx, id, '1.2500'))).toBe(false);
    expect(await rowsOf(id)).toEqual([{ kind: 'estimate', usd: '1.2500', store_id: null, is_final: false }]);
  });

  test('does not book a job that is no longer queued', async () => {
    const id = await newJob({ status: 'running' });
    expect(await withTransaction(pool, (tx) => reserve(tx, id, '1'))).toBe(false);
    expect(await rowsOf(id)).toEqual([]);
  });

  test('books 0 USD for a mock job, from reserve to settle', async () => {
    const id = await reservedJob('9.0000', { isMock: true, status: 'running' });
    expect(await settle(pool, id, { status: 'succeeded', costUsd: 9, outputAssetId: await asset(), posterAssetId: null })).toBe(true);
    expect(await rowsOf(id)).toEqual([
      { kind: 'estimate', usd: '0.0000', store_id: null, is_final: false },
      { kind: 'actual_adjustment', usd: '0.0000', store_id: null, is_final: true },
    ]);
  });
});

describe('month and day', () => {
  test.each([
    ['2026-10-31T16:59:00Z', '2026-10', '2026-10-31'], // 23:59 ICT on the last day of the month
    ['2026-10-31T17:00:00Z', '2026-11', '2026-11-01'], // 00:00 ICT the next day
  ])('a job created at %s is booked in %s (ICT)', async (createdAt, month, day) => {
    const id = await reservedJob('1.0000', { createdAt, status: 'running' });
    await settle(pool, id, { status: 'succeeded', costUsd: 2, outputAssetId: await asset(), posterAssetId: null });
    const { rows } = await pool.query(`select distinct month, day::text from cost_entries where job_id = $1`, [id]);
    expect(rows).toEqual([{ month, day }]);
  });
});

describe('settle', () => {
  test('brings a succeeded job to the larger of the reported cost and the estimate', async () => {
    const dear = await reservedJob('1.0000', { status: 'running' });
    const cheap = await reservedJob('3.0000', { status: 'running' });
    const output = await asset();
    expect(await settle(pool, dear, { status: 'succeeded', costUsd: '1.7500', outputAssetId: output, posterAssetId: null })).toBe(true);
    expect(await settle(pool, cheap, { status: 'succeeded', costUsd: 1, outputAssetId: await asset(), posterAssetId: null })).toBe(true);
    expect(await total(dear)).toEqual({ usd: '1.7500', is_final: true });
    expect(await total(cheap)).toEqual({ usd: '3.0000', is_final: true });
    expect((await pool.query('select status, output_asset_id from jobs where id = $1', [dear])).rows[0]).toEqual({ status: 'succeeded', output_asset_id: output });
  });

  test('releases the estimate of a failed job the provider did not bill, and bills one it did', async () => {
    const free = await reservedJob('2.0000', { status: 'running' });
    const billed = await reservedJob('2.0000', { status: 'running' });
    await settle(pool, free, { status: 'failed', costUsd: 0, error: 'rejected' });
    await settle(pool, billed, { status: 'failed', costUsd: 2.5, error: 'crashed late' });
    expect((await rowsOf(free)).map((r) => [r.kind, r.usd])).toEqual([['estimate', '2.0000'], ['release', '-2.0000']]);
    expect(await total(free)).toEqual({ usd: '0.0000', is_final: true });
    expect(await total(billed)).toEqual({ usd: '2.5000', is_final: true });
    expect(await statusOf(free)).toBe('failed');
  });

  test("books a failure's exact cost as it is (the calls a seamless pattern made before it stopped), and keeps raising any other failure to the estimate", async () => {
    const partial = await reservedJob('0.1020', { status: 'running' }); // three calls of 0.034
    const single = await reservedJob('0.1020', { status: 'running' });
    const unbilled = await reservedJob('0.1020', { status: 'running' });
    await settle(pool, partial, { status: 'failed', costUsd: 0.034, error: 'stopped after 1 of 3 calls', exact: true });
    await settle(pool, single, { status: 'failed', costUsd: 0.034, error: 'crashed late' });
    await settle(pool, unbilled, { status: 'failed', costUsd: 0, error: 'refused', exact: true });
    expect((await rowsOf(partial)).map((r) => [r.kind, r.usd])).toEqual([['estimate', '0.1020'], ['actual_adjustment', '-0.0680']]);
    expect(await total(partial)).toEqual({ usd: '0.0340', is_final: true });
    expect(await total(single)).toEqual({ usd: '0.1020', is_final: true });
    expect(await total(unbilled)).toEqual({ usd: '0.0000', is_final: true });
  });

  test('only one of two concurrent settlements books the job', async () => {
    const id = await reservedJob('1.0000', { status: 'running' });
    const results = await Promise.all([
      settle(pool, id, { status: 'succeeded', costUsd: 4, outputAssetId: await asset(), posterAssetId: null }),
      settle(pool, id, { status: 'succeeded', costUsd: 4, outputAssetId: await asset(), posterAssetId: null }),
    ]);
    expect(results.sort()).toEqual([false, true]);
    expect((await rowsOf(id)).map((r) => r.kind)).toEqual(['estimate', 'actual_adjustment']);
  });

  test('ignores a job that is not running', async () => {
    const id = await reservedJob('1.0000', { status: 'timed_out' });
    expect(await settle(pool, id, { status: 'failed', costUsd: 0, error: 'x' })).toBe(false);
    expect(await total(id)).toEqual({ usd: '1.0000', is_final: false });
  });

  test('refuses a running job whose ledger is already closed', async () => {
    const id = await reservedJob('1.0000', { status: 'running' });
    await pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, provider, model, is_final, workspace_id)
       select 'actual_adjustment', 0, month, day, user_id, team_id, job_id, provider, model, true, workspace_id from cost_entries where job_id = $1`,
      [id],
    );
    expect(await settle(pool, id, { status: 'succeeded', costUsd: 9, outputAssetId: await asset(), posterAssetId: null })).toBe(false);
    expect(await statusOf(id)).toBe('running');
    expect((await rowsOf(id)).map((r) => r.kind)).toEqual(['estimate', 'actual_adjustment']);
  });
});

describe('release', () => {
  test('fails a queued job and takes its estimate back, once', async () => {
    const id = await reservedJob('2.0000');
    expect(await release(pool, id, 'no adapter')).toBe(true);
    expect(await release(pool, id, 'no adapter')).toBe(false);
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
    expect((await pool.query('select status, error from jobs where id = $1', [id])).rows[0]).toEqual({ status: 'failed', error: 'no adapter' });
  });
});

describe('provider tokens', () => {
  const tokens = async (id: string) => (await pool.query('select provider_tokens as t from jobs where id = $1', [id])).rows[0].t;

  test('settle keeps the tokens the provider billed on a succeeded job and on a billed failure, and null when it did not say', async () => {
    const ok = await reservedJob('1.0000', { status: 'running' });
    const rejected = await reservedJob('1.0000', { status: 'running' });
    const unsaid = await reservedJob('1.0000', { status: 'running' });
    const free = await reservedJob('1.0000', { status: 'running' });
    await settle(pool, ok, { status: 'succeeded', costUsd: 1, outputAssetId: await asset(), posterAssetId: null, tokens: 108_900 });
    await settle(pool, rejected, { status: 'failed', costUsd: 1, billed: true, error: 'below 720p', tokens: 50_000 });
    await settle(pool, unsaid, { status: 'succeeded', costUsd: 1, outputAssetId: await asset(), posterAssetId: null });
    await settle(pool, free, { status: 'failed', costUsd: 0, error: 'rejected' });
    expect(await Promise.all([ok, rejected, unsaid, free].map(tokens))).toEqual([108_900, 50_000, null, null]);
  });

  test('a late success keeps its tokens and a late failure does not', async () => {
    const late = await reservedJob('1.0000', { status: 'timed_out' });
    const failed = await reservedJob('1.0000', { status: 'timed_out' });
    expect(await lateBill(pool, late, 1.2, true, 244_800)).toBe(true);
    expect(await lateBill(pool, failed, 0, false)).toBe(true);
    expect([await tokens(late), await tokens(failed)]).toEqual([244_800, null]);
  });
});

describe('lateBill', () => {
  test('bills a timed-out job to the larger of the cost and the estimate, and keeps its status', async () => {
    const id = await reservedJob('2.0000', { status: 'timed_out' });
    expect(await lateBill(pool, id, 3.5)).toBe(true);
    expect(await lateBill(pool, id, 3.5)).toBe(false);
    expect((await rowsOf(id)).map((r) => [r.kind, r.usd])).toEqual([['estimate', '2.0000'], ['late_bill', '1.5000']]);
    expect(await total(id)).toEqual({ usd: '3.5000', is_final: true });
    expect(await statusOf(id)).toBe('timed_out');
  });

  test('releases the estimate when the provider reports no charge for a failed job', async () => {
    const id = await reservedJob('2.0000', { status: 'timed_out' });
    expect(await lateBill(pool, id, 0)).toBe(true);
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
  });

  test('keeps the estimate of a late success that reports no cost', async () => {
    const id = await reservedJob('2.0000', { status: 'failed_unknown' });
    expect(await lateBill(pool, id, 0, true)).toBe(true);
    expect(await total(id)).toEqual({ usd: '2.0000', is_final: true });
  });

  test('ignores a job that is still running', async () => {
    const id = await reservedJob('2.0000', { status: 'running' });
    expect(await lateBill(pool, id, 5)).toBe(false);
  });

  test("books a late failure's exact cost as it is, but a late success and an inexact failure at the estimate at least", async () => {
    const [exact, inexact, success] = [await reservedJob('0.1020', { status: 'timed_out' }), await reservedJob('0.1020', { status: 'failed_unknown' }), await reservedJob('0.1020', { status: 'timed_out' })];
    expect(await lateBill(pool, exact, 0.068, false, undefined, true)).toBe(true);
    expect(await lateBill(pool, inexact, 0.068)).toBe(true);
    expect(await lateBill(pool, success, 0.068, true, undefined, true)).toBe(true); // exact applies to a failure only
    expect((await rowsOf(exact)).map((r) => [r.kind, r.usd])).toEqual([['estimate', '0.1020'], ['late_bill', '-0.0340']]);
    expect([await total(exact), await total(inexact), await total(success)]).toEqual([{ usd: '0.0680', is_final: true }, { usd: '0.1020', is_final: true }, { usd: '0.1020', is_final: true }]);
  });
});

describe('close24h', () => {
  test('closes a job 24 hours after its timeout with a final 0 USD row that keeps the estimate', async () => {
    const id = await reservedJob('2.0000', { status: 'timed_out', finishedAt: new Date(Date.now() - 23 * 3_600_000).toISOString() });
    expect(await close24h(pool, id)).toBe(false);
    await pool.query(`update jobs set finished_at = now() - interval '25 hours' where id = $1`, [id]);
    expect(await close24h(pool, id)).toBe(true);
    expect(await close24h(pool, id)).toBe(false);
    expect((await rowsOf(id)).map((r) => [r.kind, r.usd, r.is_final])).toEqual([['estimate', '2.0000', false], ['actual_adjustment', '0.0000', true]]);
    expect(await total(id)).toEqual({ usd: '2.0000', is_final: true });
  });

  test('also closes a failed_unknown job', async () => {
    const id = await reservedJob('1.0000', { status: 'failed_unknown', finishedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() });
    expect(await close24h(pool, id)).toBe(true);
  });
});

describe('reassignStore', () => {
  const perStore = async (jobId: string) =>
    (await pool.query(`select store_id, sum(usd)::text as usd from cost_entries where job_id = $1 group by store_id order by store_id`, [jobId])).rows;

  test('moves the net balance to the new store as a pair, and later rows follow', async () => {
    const id = await reservedJob('3.0000', { storeId: 'store-a', status: 'running' });
    expect(await reassignStore(pool, id, 'store-b')).toBe(true);
    expect(await reassignStore(pool, id, 'store-b')).toBe(false);
    expect((await rowsOf(id)).map((r) => [r.kind, r.usd, r.store_id])).toEqual([
      ['estimate', '3.0000', 'store-a'],
      ['store_reassign', '-3.0000', 'store-a'],
      ['store_reassign', '3.0000', 'store-b'],
    ]);
    await settle(pool, id, { status: 'succeeded', costUsd: 5, outputAssetId: await asset(), posterAssetId: null });
    expect(await perStore(id)).toEqual([{ store_id: 'store-a', usd: '0.0000' }, { store_id: 'store-b', usd: '5.0000' }]);
    expect(await total(id)).toEqual({ usd: '5.0000', is_final: true });
  });

  test('moves a job with no store to a store and back to none', async () => {
    const id = await reservedJob('2.0000');
    await reassignStore(pool, id, 'store-a');
    await reassignStore(pool, id, null);
    expect(await perStore(id)).toEqual([{ store_id: 'store-a', usd: '0.0000' }, { store_id: null, usd: '2.0000' }]);
    expect((await pool.query('select store_id from jobs where id = $1', [id])).rows[0].store_id).toBeNull();
  });

  const assignment = { workspaceId: 'ws_vet', expectedErpCode: 'erp-b' };
  const jobAudit = async (id: string) => (await pool.query(
    "select actor_id, action, new_value from audit_entries where target = $1", [`job:${id}`],
  )).rows;

  async function waitForStoreLock() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await pool.query(
        "select 1 from pg_stat_activity where datname = current_database() and query like 'select %from stores %for %update' and cardinality(pg_blocking_pids(pid)) > 0",
      );
      if (rows.length) return;
      await setTimeout(20);
    }
    throw new Error('The second transaction did not wait for the store row lock');
  }

  test('rejects a changed mapping after waiting for the ERP-code writer to commit', async () => {
    await pool.query("update stores set erp_code = 'ERP-B' where id = 'store-b'");
    const id = await reservedJob('2.0000', { storeId: 'store-a' });
    const before = await rowsOf(id);
    let assigning: Promise<unknown> | undefined;
    await withTransaction(pool, async (tx) => {
      // The same row and lock as the native erp-code endpoint.
      await tx.query('select erp_code from stores where id = $1 and workspace_id = $2 for update', ['store-b', 'ws_vet']);
      await tx.query("update stores set erp_code = null where id = 'store-b'");
      assigning = expect(reassignStore(pool, id, 'store-b', 'u1', assignment)).rejects.toMatchObject({ code: 'store_mapping_changed' });
      await waitForStoreLock();
    });
    await assigning;
    expect((await pool.query('select store_id from jobs where id = $1', [id])).rows[0].store_id).toBe('store-a');
    expect(await rowsOf(id)).toEqual(before);
    expect(await jobAudit(id)).toEqual([]);
  });

  test('lets the ERP-code writer proceed only after the guarded ledger and audit commit', async () => {
    await pool.query("update stores set erp_code = 'ERP-B' where id = 'store-b'");
    const id = await reservedJob('2.0000', { storeId: 'store-a' });
    let mapping: Promise<void> | undefined;
    const observedPool: LedgerPool = {
      query: (sql, values) => pool.query(sql, values),
      async connect() {
        const client = await pool.connect();
        return {
          release: () => client.release(),
          async query(sql, values) {
            const result = await client.query(sql, values);
            if (sql.startsWith('insert into audit_entries')) {
              mapping = withTransaction(pool, async (tx) => {
                await tx.query('select erp_code from stores where id = $1 and workspace_id = $2 for update', ['store-b', 'ws_vet']);
                expect(await jobAudit(id)).toEqual([{ actor_id: 'u1', action: 'store.reassign', new_value: { storeId: 'store-b' } }]);
                await tx.query("update stores set erp_code = 'ERP-B-NEW' where id = 'store-b'");
              });
              await waitForStoreLock();
            }
            return result;
          },
        };
      },
    };
    expect(await reassignStore(observedPool, id, 'store-b', 'u1', assignment)).toBe(true);
    await mapping;
    expect(await perStore(id)).toEqual([{ store_id: 'store-a', usd: '0.0000' }, { store_id: 'store-b', usd: '2.0000' }]);
    await expect(reassignStore(pool, id, 'store-b', 'u1', assignment)).rejects.toMatchObject({ code: 'store_mapping_changed' });
    expect(await reassignStore(pool, id, null, 'u1', { workspaceId: 'ws_vet' })).toBe(true);
  });

  test('writes no rows for a mock job, which has no balance to move', async () => {
    const id = await reservedJob('2.0000', { isMock: true });
    await reassignStore(pool, id, 'store-a');
    expect((await rowsOf(id)).map((r) => r.usd)).toEqual(['0.0000']);
  });
});

describe('bookShared', () => {
  test('books a bake-off row once per ref', async () => {
    const entry = { kind: 'bakeoff' as const, usd: '12.3400', month: '2026-08', provider: 'fal', ref: 'bakeoff-2026-08-fal' };
    expect(await bookShared(pool, entry)).toBe(true);
    expect(await bookShared(pool, entry)).toBe(false);
    const { rows } = await pool.query(`select usd::text, is_final, job_id, user_id, team_id from cost_entries where ref = 'bakeoff-2026-08-fal'`);
    expect(rows).toEqual([{ usd: '12.3400', is_final: true, job_id: null, user_id: null, team_id: null }]);
  });

  test('requires a note on a manual adjustment', async () => {
    await expect(bookShared(pool, { kind: 'manual_adjustment', usd: -1, month: '2026-10', ref: 'adj-no-note' })).rejects.toThrow(/cost_entries_manual_note_check/);
    expect(await bookShared(pool, { kind: 'manual_adjustment', usd: -1, month: '2026-10', ref: 'adj-refund', note: 'refund from the provider' })).toBe(true);
  });

  test('refuses a row without a ref, so a re-run cannot book it twice', async () => {
    const before = (await pool.query('select count(*)::int as n from cost_entries')).rows[0].n;
    for (const ref of ['', '  ', undefined]) {
      await expect(bookShared(pool, { kind: 'bakeoff', usd: 1, month: '2026-10', provider: 'fal', ref } as unknown as Parameters<typeof bookShared>[1])).rejects.toThrow(/needs a ref/);
    }
    expect((await pool.query('select count(*)::int as n from cost_entries')).rows[0].n).toBe(before);
  });
});

describe('bookLlm', () => {
  const llmRows = (ref: string) =>
    pool.query(`select usd::text, month, day::text, user_id, team_id, store_id, job_id, provider, model, is_final from cost_entries where ref = $1`, [ref]).then((r) => r.rows);

  test("books a job's Enhance once on the job, without closing it, and settling neither absorbs nor releases it", async () => {
    const id = await reservedJob('1.0000', { status: 'running', storeId: 'store-a', createdAt: '2026-10-31T18:30:00Z' });
    expect(await bookLlm(pool, { enhance: id }, { costUsd: 0.00041, provider: 'fal', model: 'google/gemini-2.5-flash' })).toBe(true);
    expect(await bookLlm(pool, { enhance: id }, { costUsd: 0.00041, provider: 'fal', model: 'google/gemini-2.5-flash' })).toBe(false); // a retry books nothing
    expect(await llmRows(`llm:enhance:${id}`)).toEqual([
      { usd: '0.0004', month: '2026-11', day: '2026-11-01', user_id: 'u1', team_id: 'team-b', store_id: 'store-a', job_id: id, provider: 'fal', model: 'google/gemini-2.5-flash', is_final: false },
    ]);
    expect(await total(id)).toEqual({ usd: '1.0004', is_final: false });
    expect(await settle(pool, id, { status: 'succeeded', costUsd: '1.5000', outputAssetId: await asset(), posterAssetId: null })).toBe(true);
    expect(await total(id)).toEqual({ usd: '1.5004', is_final: true });
    const unbilled = await reservedJob('1.0000', { status: 'running' });
    await bookLlm(pool, { enhance: unbilled }, { costUsd: 0.0003, provider: 'fal', model: 'm' });
    expect(await release(pool, unbilled, 'refused')).toBe(true);
    expect(await total(unbilled)).toEqual({ usd: '0.0003', is_final: true }); // the provider run is released, the LLM call stays billed
  });

  test("books a job's product check once on the job after it settled, leaving the settled rows as they were and counted in job_costs", async () => {
    const id = await reservedJob('1.0000', { status: 'running', storeId: 'store-a', createdAt: '2026-10-31T18:30:00Z' });
    expect(await settle(pool, id, { status: 'succeeded', costUsd: '1.5000', outputAssetId: await asset(), posterAssetId: null })).toBe(true);
    const settled = (await pool.query(`select kind, usd::text, is_final from cost_entries where job_id = $1 order by id`, [id])).rows;
    expect(await bookLlm(pool, { qc: id }, { costUsd: 0.0021, provider: 'fal', model: 'google/gemini-2.5-flash' })).toBe(true);
    expect(await bookLlm(pool, { qc: id }, { costUsd: 0.0021, provider: 'fal', model: 'google/gemini-2.5-flash' })).toBe(false); // a repeat books nothing
    expect(await llmRows(`llm:qc:${id}`)).toEqual([
      { usd: '0.0021', month: '2026-11', day: '2026-11-01', user_id: 'u1', team_id: 'team-b', store_id: 'store-a', job_id: id, provider: 'fal', model: 'google/gemini-2.5-flash', is_final: false },
    ]);
    expect((await pool.query(`select kind, usd::text, is_final from cost_entries where job_id = $1 and kind <> 'llm' order by id`, [id])).rows).toEqual(settled);
    expect(await total(id)).toEqual({ usd: '1.5021', is_final: true });
  });

  test("books a suggestion or translation run without a job, on the member and the member's team, final", async () => {
    await pool.query(`insert into users (id, email, name, team_id) values ('u-llm', 'u-llm@example.test', 'u-llm', 'team-b')`);
    await pool.query(`insert into suggestion_runs (id, user_id, input, created_at, workspace_id) values ('run-llm', 'u-llm', '{}', '2026-10-30T03:00:00Z', 'ws_vet')`);
    expect(await bookLlm(pool, { suggestion: 'run-llm' }, { costUsd: 0.00055, provider: 'openai', model: 'gpt-6-luna' })).toBe(true);
    expect(await bookLlm(pool, { suggestion: 'run-llm' }, { costUsd: 0.00055, provider: 'openai', model: 'gpt-6-luna' })).toBe(false);
    expect(await llmRows('llm:suggestion:run-llm')).toEqual([
      { usd: '0.0006', month: '2026-10', day: '2026-10-30', user_id: 'u-llm', team_id: 'team-b', store_id: null, job_id: null, provider: 'openai', model: 'gpt-6-luna', is_final: true },
    ]);
  });

  test("books a reference-video analysis without a job, on the member, team and store, final", async () => {
    await pool.query(`insert into analyses (id, user_id, team_id, store_id, source_key, created_at, workspace_id) values ('an-1', 'u1', 'team-b', 'store-a', 'inputs/x.mp4', '2026-10-28T09:00:00Z', 'ws_vet')`);
    expect(await bookLlm(pool, { analysis: 'an-1' }, { costUsd: 0.02, provider: 'byteplus', model: 'seed-2-0-lite-260428' })).toBe(true);
    expect(await bookLlm(pool, { analysis: 'an-1' }, { costUsd: 0.02, provider: 'byteplus', model: 'seed-2-0-lite-260428' })).toBe(false);
    expect(await llmRows('llm:analysis:an-1')).toEqual([
      { usd: '0.0200', month: '2026-10', day: '2026-10-28', user_id: 'u1', team_id: 'team-b', store_id: 'store-a', job_id: null, provider: 'byteplus', model: 'seed-2-0-lite-260428', is_final: true },
    ]);
  });

  test("books each scene write of a storyboard once, on the board's member, team and store and ICT day, final and with no connection", async () => {
    await pool.query(
      `insert into storyboards (id, image_batch, user_id, team_id, store_id, workspace_id, idea, aspect, model_id, duration_s, created_at) values ('sb-1', 'sb-1-img', 'u1', 'team-b', 'store-a', 'ws_vet', 'An idea', '9:16', 'veo-3.1-lite', 6, '2026-10-31T18:30:00Z')`,
    );
    expect(await bookLlm(pool, { storyboard: 'sb-1', step: 'write:0' }, { costUsd: 0.0012, provider: 'openai', model: 'gpt-6-luna' })).toBe(true);
    expect(await bookLlm(pool, { storyboard: 'sb-1', step: 'write:0' }, { costUsd: 0.0012, provider: 'openai', model: 'gpt-6-luna' })).toBe(false); // a repeat books nothing
    expect(await bookLlm(pool, { storyboard: 'sb-1', step: 'write:2' }, { costUsd: 0.0009, provider: 'openai', model: 'gpt-6-luna' })).toBe(true); // a later rewrite is its own row
    expect(await llmRows('llm:storyboard:sb-1:write:0')).toEqual([
      { usd: '0.0012', month: '2026-11', day: '2026-11-01', user_id: 'u1', team_id: 'team-b', store_id: 'store-a', job_id: null, provider: 'openai', model: 'gpt-6-luna', is_final: true },
    ]);
    expect((await pool.query(`select api_token_id, workspace_id from cost_entries where ref like 'llm:storyboard:sb-1:%'`)).rows).toEqual([
      { api_token_id: null, workspace_id: 'ws_vet' },
      { api_token_id: null, workspace_id: 'ws_vet' },
    ]);
  });

  test('books nothing for a null cost, a 0 cost or one that rounds to 0 USD', async () => {
    const id = await reservedJob('1.0000', { status: 'running' });
    for (const cost of [null, 0, 0.00004]) expect(await bookLlm(pool, { enhance: id }, { costUsd: cost, provider: 'fal', model: 'm' })).toBe(false);
    expect((await rowsOf(id)).map((r) => r.kind)).toEqual(['estimate']);
  });
});

describe('bookInvoice', () => {
  test('books the difference to the ledger, and a re-entry books only what is new', async () => {
    const month = '2026-09';
    const id = await reservedJob('2.0000', { createdAt: '2026-09-15T05:00:00Z', provider: 'vertex', status: 'running' });
    await settle(pool, id, { status: 'succeeded', costUsd: 5, outputAssetId: await asset(), posterAssetId: null });
    await bookShared(pool, { kind: 'bakeoff', usd: 2, month, provider: 'vertex', ref: 'bakeoff-2026-09-vertex' });
    const invoiceDiffs = async () => (await pool.query(`select usd::text, ref from cost_entries where kind = 'invoice_diff' and month = $1 order by id`, [month])).rows;

    expect(await bookInvoice(pool, { month, provider: 'vertex', totalUsd: 10 })).toBe('3.0000'); // 10 - (5 + 2)
    expect(await bookInvoice(pool, { month, provider: 'vertex', totalUsd: '10.0000' })).toBe('0.0000');
    expect(await invoiceDiffs()).toEqual([{ usd: '3.0000', ref: 'invoice-2026-09-vertex-1' }]);

    expect(await bookInvoice(pool, { month, provider: 'vertex', totalUsd: 9.5 })).toBe('-0.5000');
    expect(await invoiceDiffs()).toEqual([{ usd: '3.0000', ref: 'invoice-2026-09-vertex-1' }, { usd: '-0.5000', ref: 'invoice-2026-09-vertex-2' }]);
    expect((await pool.query(`select sum(usd)::text as usd from cost_entries where month = $1 and provider = 'vertex'`, [month])).rows[0].usd).toBe('9.5000');
    expect((await pool.query(`select total_usd::text from provider_invoices where month = $1 and provider = 'vertex'`, [month])).rows).toEqual([{ total_usd: '9.5000' }]);
  });

  test('refuses a month that is not YYYY-MM', async () => {
    await expect(bookInvoice(pool, { month: '2026-9', provider: 'fal', totalUsd: 1 })).rejects.toThrow(/not a month/);
  });
});

describe('cancelQueued', () => {
  test('cancels the owner queued job: failed with the canceled marker, the estimate released to a final 0', async () => {
    const id = await reservedJob('1.5000');
    expect(await cancelQueued(pool, id, 'u1', 'ws_vet')).toBe('canceled');
    expect((await pool.query('select status, error, finished_at is not null as done from jobs where id = $1', [id])).rows[0]).toEqual({ status: 'failed', error: CANCELED_ERROR, done: true });
    expect((await rowsOf(id)).map((r) => [r.kind, r.usd, r.is_final])).toEqual([['estimate', '1.5000', false], ['release', '-1.5000', true]]);
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
    expect(await cancelQueued(pool, id, 'u1', 'ws_vet')).toBe('started'); // no longer queued: a second cancel changes nothing
    expect(await rowsOf(id)).toHaveLength(2);
  });

  test('refuses a job that is submitting, running or finished, and changes nothing', async () => {
    for (const status of ['submitting', 'running', 'succeeded', 'failed', 'timed_out']) {
      const id = await reservedJob('1.5000', { status });
      expect(await cancelQueued(pool, id, 'u1', 'ws_vet')).toBe('started');
      expect((await pool.query('select status, error from jobs where id = $1', [id])).rows[0]).toEqual({ status, error: null });
      expect(await rowsOf(id)).toHaveLength(1);
    }
  });

  test('treats another member and an unknown id as not found', async () => {
    const id = await reservedJob('1.5000');
    expect(await cancelQueued(pool, id, 'someone-else', 'ws_vet')).toBe('not_found');
    expect(await cancelQueued(pool, 'no-such-job', 'u1', 'ws_vet')).toBe('not_found');
    expect((await pool.query('select status from jobs where id = $1', [id])).rows[0].status).toBe('queued');
  });

  test('cancels a queued job that has no ledger rows without booking any', async () => {
    const id = await newJob();
    expect(await cancelQueued(pool, id, 'u1', 'ws_vet')).toBe('canceled');
    expect(await rowsOf(id)).toEqual([]);
  });
});

describe('agent connection tagging (api_token_id)', () => {
  const tokenRows = async (where: string, value: string) =>
    (await pool.query(`select kind, api_token_id from cost_entries where ${where} = $1 order by id`, [value])).rows as { kind: string; api_token_id: string | null }[];

  beforeAll(async () => {
    await pool.query(
      `insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash, expires_at) values ('tokLedger001', 'u1', 'ws_vet', 'pat', 'ledger', '\x01', now() + interval '30 days')`,
    );
  });

  test("a job's estimate, settle, release and Enhance rows carry the job's connection", async () => {
    const settled = await reservedJob('1.0000', { status: 'running' });
    const released = await reservedJob('0.5000', { status: 'running' });
    await pool.query(`update jobs set api_token_id = 'tokLedger001' where id in ($1, $2)`, [settled, released]);
    // The estimates were booked before the tag was set; the rows booked from now on copy it.
    expect(await settle(pool, settled, { status: 'succeeded', costUsd: '1.2000', outputAssetId: await asset(), posterAssetId: null })).toBe(true);
    expect(await bookLlm(pool, { enhance: settled }, { costUsd: 0.001, provider: 'fal', model: 'm' })).toBe(true);
    expect(await release(pool, released, 'unbilled')).toBe(true);
    expect((await tokenRows('job_id', settled)).slice(1)).toEqual([
      { kind: 'actual_adjustment', api_token_id: 'tokLedger001' },
      { kind: 'llm', api_token_id: 'tokLedger001' },
    ]);
    expect((await tokenRows('job_id', released)).slice(1)).toEqual([{ kind: 'release', api_token_id: 'tokLedger001' }]);

    const tagged = await newJob();
    await pool.query(`update jobs set api_token_id = 'tokLedger001' where id = $1`, [tagged]);
    expect(await withTransaction(pool, (tx) => reserve(tx, tagged, '0.3000'))).toBe(true);
    expect(await tokenRows('job_id', tagged)).toEqual([{ kind: 'estimate', api_token_id: 'tokLedger001' }]);
    // A browser job's rows stay untagged.
    const plain = await reservedJob('0.2000');
    expect(await tokenRows('job_id', plain)).toEqual([{ kind: 'estimate', api_token_id: null }]);
  });

  test('analysis, suggestion and remake llm rows carry their own row connection; shared and invoice rows none', async () => {
    await pool.query(
      `insert into analyses (id, user_id, team_id, source_key, workspace_id, api_token_id) values ('an-tok', 'u1', 'team-b', 'inputs/t.mp4', 'ws_vet', 'tokLedger001'),
         ('an-plain', 'u1', 'team-b', 'inputs/p.mp4', 'ws_vet', null)`,
    );
    await pool.query(`insert into suggestion_runs (id, user_id, input, workspace_id, api_token_id) values ('run-tok', 'u1', '{}', 'ws_vet', 'tokLedger001')`);
    await pool.query(
      `insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('img-tok', 'u1', 'input', 'img-tok', 'a.png', 'image/png', 1, 'ws_vet')`,
    );
    await pool.query(
      `insert into remakes (id, user_id, team_id, analysis_id, product_asset_id, shots, workspace_id, api_token_id) values ('rm-tok', 'u1', 'team-b', 'an-tok', 'img-tok', '[1]', 'ws_vet', 'tokLedger001')`,
    );
    expect(await bookLlm(pool, { analysis: 'an-tok' }, { costUsd: 0.02, provider: 'byteplus', model: 'm' })).toBe(true);
    expect(await bookLlm(pool, { analysis: 'an-plain' }, { costUsd: 0.02, provider: 'byteplus', model: 'm' })).toBe(true);
    expect(await bookLlm(pool, { suggestion: 'run-tok' }, { costUsd: 0.001, provider: 'openai', model: 'm' })).toBe(true);
    expect(await bookLlm(pool, { remake: 'rm-tok', step: '1:edit' }, { costUsd: 0.4, provider: 'fal', model: 'm' })).toBe(true);
    const byRef = async (ref: string) => (await pool.query('select api_token_id from cost_entries where ref = $1', [ref])).rows[0].api_token_id;
    expect(await byRef('llm:analysis:an-tok')).toBe('tokLedger001');
    expect(await byRef('llm:analysis:an-plain')).toBeNull();
    expect(await byRef('llm:suggestion:run-tok')).toBe('tokLedger001');
    expect(await byRef('llm:remake:rm-tok:1:edit')).toBe('tokLedger001');

    expect(await bookShared(pool, { kind: 'manual_adjustment', usd: '1.0000', month: '2026-11', ref: 'tok-shared', note: 'n' })).toBe(true);
    expect(await byRef('tok-shared')).toBeNull();
    await bookInvoice(pool, { month: '2026-07', provider: 'tok-provider', totalUsd: '3.0000' });
    expect((await pool.query(`select api_token_id from cost_entries where kind = 'invoice_diff' and provider = 'tok-provider'`)).rows).toEqual([{ api_token_id: null }]);
  });
});
