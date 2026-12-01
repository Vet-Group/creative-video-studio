// The product check's target and run against a disposable database; images are read from memory, so no bucket is needed.
import { randomUUID } from 'node:crypto';
import type { QcChecker } from '@cvs/core/qc';
import { createPool } from '@cvs/db/client';
import { createTestDatabase } from '@cvs/db/testing';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { fakeChecker, qcFeatures, qcTarget, runQc } from './qc';

const testDb = await createTestDatabase();
const pool = createPool(testDb.url, 4);
const ALL = qcFeatures('listing_set,mockup_pack,product_recolor,background_changer,multi_angle,image,try_on');
const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c00' } }).png().toBuffer();
const read = async () => new Uint8Array(png);
let model = '';

beforeAll(async () => {
  await pool.query(`insert into users (id, email, name) values ('u1', 'u1@example.test', 'u1')`);
  await pool.query(`insert into workspaces (id, name) values ('ws_partner', 'Partner Co')`);
  model = (await pool.query(`select id from model_configs limit 1`)).rows[0].id;
});

afterAll(async () => {
  await pool.end();
  await testDb.drop();
});

async function asset(filename = 'p.png', workspace = 'ws_vet'): Promise<string> {
  const id = randomUUID();
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, $3, 'image/png', 1, $4)`, [id, `assets/${id}`, filename, workspace]);
  return id;
}

async function job(feature: string, inputs: string[], o: { params?: Record<string, string>; isMock?: boolean; workspace?: string; status?: string; qc?: object } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, is_mock, workspace_id, status, output_asset_id, qc)
     values ($1, 'u1', 'team-unassigned', $2, $3, 'mock', 'p', '3:4', 0, $4, $5, $6, $7, $8, $9, $10)`,
    [id, feature, model, JSON.stringify(o.params ?? {}), inputs, o.isMock ?? false, o.workspace ?? 'ws_vet', o.status ?? 'succeeded', await asset('out.png'), o.qc ? JSON.stringify(o.qc) : null],
  );
  return id;
}

const opts = { features: ALL, mock: false };
const pending = { status: 'pending', pendingAt: '2026-11-30T08:00:00.000Z' };
const qcOf = async (id: string) => (await pool.query('select qc from jobs where id = $1', [id])).rows[0].qc;

describe('qcFeatures', () => {
  test('reads the comma list, keeping only the features the check knows; empty or unset is off', () => {
    expect(qcFeatures(' listing_set, video ,try_on,')).toEqual(['listing_set', 'try_on']);
    expect(qcFeatures('')).toEqual([]);
    expect(qcFeatures(undefined)).toEqual([]); // CVS_QC_FEATURES unset in the test environment
  });
});

describe('qcTarget', () => {
  test('picks the product photo(s) per feature', async () => {
    const [a, b, c, d, e] = await Promise.all([asset(), asset(), asset(), asset(), asset()]);
    const target = async (feature: string, inputs: string[], params?: Record<string, string>) => (await qcTarget(pool, await job(feature, inputs, { params }), opts))?.products;
    expect(await target('listing_set', [a])).toEqual([a]);
    expect(await target('product_recolor', [a], { color: '#111111' })).toEqual([a]);
    expect(await target('multi_angle', [a], { view: 'back' })).toEqual([a]);
    // Background Changer's second input is the reference scene: never compared.
    expect(await target('background_changer', [a, b])).toEqual([a]);
    expect(await target('mockup_pack', [a])).toEqual([a]);
    expect(await target('mockup_pack', [a, b])).toEqual([a, b]);
    // Try On: the garments after the person, at most three, and not the background after them.
    expect(await target('try_on', [a, b, c], { garments: '1' })).toEqual([b]);
    expect(await target('try_on', [a, b, c, d, e])).toEqual([b, c, d]);
  });

  test('tells the mockup pack whether it has a blank', async () => {
    const [a, b] = await Promise.all([asset(), asset()]);
    expect((await qcTarget(pool, await job('mockup_pack', [a], { params: { product: 'mug' } }), opts))?.input).toEqual({ feature: 'mockup_pack', params: { product: 'mug' }, blank: false });
    expect((await qcTarget(pool, await job('mockup_pack', [a, b], { params: { product: 'mug' } }), opts))?.input.blank).toBe(true);
  });

  test("checks a generic image only against its first input that is a shelf photo of the job's workspace", async () => {
    const [plain, shelf, other] = await Promise.all([asset(), asset(), asset()]);
    await pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ('prod-qc', 'u1', 'ws_vet', 'Shirt', $1)`, [[shelf]]);
    await pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ('prod-qc-partner', 'u1', 'ws_partner', 'Mug', $1)`, [[other]]);
    expect((await qcTarget(pool, await job('image', [plain, shelf]), opts))?.products).toEqual([shelf]);
    expect(await qcTarget(pool, await job('image', [plain, other]), opts)).toBeNull();
    expect(await qcTarget(pool, await job('image', []), opts)).toBeNull();
  });

  test('a storyboard still is checked as storyboard against the board’s product photo only, never scene 1’s still, and only when storyboard is listed', async () => {
    const [prod, anchor, other] = await Promise.all([asset(), asset(), asset()]);
    const batch = randomUUID();
    await pool.query(
      `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, product_asset_id, idea, aspect, model_id, duration_s) values ($1, $2, 'u1', 'team-unassigned', 'ws_vet', $3, 'a hoodie', '9:16', 'm', 5)`,
      [randomUUID(), batch, prod],
    );
    // Even a product photo that is a shelf photo never makes a still a generic image check.
    await pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ('prod-qc-sb', 'u1', 'ws_vet', 'Hoodie', $1)`, [[prod]]);
    const sb = { features: qcFeatures('storyboard'), mock: false };
    const params = { batch, resolution: '1K' };
    expect(await qcTarget(pool, await job('image', [prod], { params }), sb)).toEqual({ input: { feature: 'storyboard', params }, products: [prod] });
    const anchored = await job('image', [prod, anchor], { params });
    expect((await qcTarget(pool, anchored, sb))?.products).toEqual([prod]);
    expect(await qcTarget(pool, anchored, opts)).toBeNull(); // every other feature listed, image included, but not storyboard
    // An image job of that batch whose first input is not the board's product photo is a plain image job.
    expect(await qcTarget(pool, await job('image', [other], { params }), sb)).toBeNull();

    const id = await job('image', [prod, anchor], { params, qc: pending });
    let seen: Parameters<QcChecker> | undefined;
    const keys: string[] = [];
    const checker: QcChecker = async (...args) => ((seen = args), { status: 'flagged', reasons: ['print_changed'], issues: [{ type: 'print', note: 'print added' }], costUsd: 0.002, provider: 'fal', model: 'm' });
    await runQc(pool, checker, id, sb, async (key) => (keys.push(key), new Uint8Array(png)));
    expect(seen![0]).toEqual({ feature: 'storyboard', params });
    expect(seen![1]).toHaveLength(1);
    expect(keys[0]).toBe(`assets/${prod}`);
    expect(keys).not.toContain(`assets/${anchor}`);
    expect(await qcOf(id)).toMatchObject({ status: 'flagged', reasons: ['print_changed'] });
  });

  test('skips a feature not listed, a video feature, a partner workspace, and a mock job unless the checker is the stand-in', async () => {
    const a = await asset();
    expect(await qcTarget(pool, await job('listing_set', [a]), { features: ['try_on'], mock: false })).toBeNull();
    expect(await qcTarget(pool, await job('listing_set', [a]), { features: [], mock: false })).toBeNull();
    expect(await qcTarget(pool, await job('video', [a]), { features: qcFeatures(`video,${ALL.join(',')}`), mock: false })).toBeNull();
    expect(await qcTarget(pool, await job('listing_set', [a], { workspace: 'ws_partner' }), opts)).toBeNull();
    const mock = await job('listing_set', [a], { isMock: true });
    expect(await qcTarget(pool, mock, opts)).toBeNull();
    expect(await qcTarget(pool, mock, { ...opts, mock: true })).not.toBeNull();
  });
});

describe('runQc', () => {
  const answer = (v: Awaited<ReturnType<QcChecker>>): QcChecker => async () => v;

  test('writes a flagged verdict with its reasons and books the call on the job, keeping pendingAt', async () => {
    const id = await job('listing_set', [await asset()], { qc: pending });
    let seen: unknown[] = [];
    const checker: QcChecker = async (...args) => ((seen = args), { status: 'flagged', reasons: ['print_changed'], issues: [{ type: 'print', note: 'text changed' }], costUsd: 0.0021, provider: 'fal', model: 'm' });
    await runQc(pool, checker, id, opts, read);
    expect(await qcOf(id)).toMatchObject({ ...pending, status: 'flagged', reasons: ['print_changed'], model: 'm', costUsd: 0.0021, checkedAt: expect.any(String) });
    expect(seen[1]).toEqual([expect.stringMatching(/^data:image\/jpeg;base64,/)]);
    expect(seen[2]).toMatch(/^data:image\/jpeg;base64,/);
    expect((await pool.query(`select usd::text, job_id, is_final from cost_entries where ref = $1`, [`llm:qc:${id}`])).rows).toEqual([{ usd: '0.0021', job_id: id, is_final: false }]);
  });

  test('writes only over a pending check of a succeeded job', async () => {
    const a = await asset();
    const done = await job('listing_set', [a], { qc: { ...pending, status: 'ok' } });
    const failed = await job('listing_set', [a], { status: 'failed', qc: pending });
    for (const id of [done, failed]) await runQc(pool, answer({ status: 'flagged', reasons: ['deformed'], issues: [], costUsd: 0.002, provider: 'fal', model: 'm' }), id, opts, read);
    expect((await qcOf(done)).status).toBe('ok');
    expect((await qcOf(failed)).status).toBe('pending');
  });

  test('a checker that throws or outlasts the deadline writes error and leaves the job as it was', async () => {
    const boom = await job('listing_set', [await asset()], { qc: pending });
    await expect(runQc(pool, async () => Promise.reject(new Error('fal down')), boom, opts, read)).rejects.toThrow('fal down');
    expect(await qcOf(boom)).toMatchObject({ ...pending, status: 'error' });
    const slow = await job('listing_set', [await asset()], { qc: pending });
    await expect(runQc(pool, () => new Promise(() => undefined), slow, opts, read, 50)).rejects.toThrow('no verdict within 50 ms');
    expect(await qcOf(slow)).toMatchObject({ status: 'error' });
    expect((await pool.query(`select status, finished_at from jobs where id = any($1)`, [[boom, slow]])).rows).toEqual([
      { status: 'succeeded', finished_at: null },
      { status: 'succeeded', finished_at: null },
    ]);
  });

  test('the deadline covers the call only: slow image reads do not count, and an answer after it is still booked', async () => {
    const slowRead = await job('listing_set', [await asset()], { qc: pending });
    const quick = answer({ status: 'ok', issues: [], costUsd: 0.002, provider: 'fal', model: 'm' });
    await runQc(pool, quick, slowRead, opts, async () => (await new Promise((r) => setTimeout(r, 150)), new Uint8Array(png)), 100);
    expect((await qcOf(slowRead)).status).toBe('ok');
    const late = await job('listing_set', [await asset()], { qc: pending });
    const slow: QcChecker = async () => (await new Promise((r) => setTimeout(r, 150)), { status: 'ok', issues: [], costUsd: 0.003, provider: 'fal', model: 'm' });
    await expect(runQc(pool, slow, late, opts, read, 50)).rejects.toThrow('no verdict within 50 ms');
    expect((await qcOf(late)).status).toBe('error');
    await new Promise((r) => setTimeout(r, 300));
    expect((await pool.query(`select usd::text from cost_entries where ref = $1`, [`llm:qc:${late}`])).rows).toEqual([{ usd: '0.0030' }]);
  });

  test('a paid answer whose verdict cannot be written writes error and is booked all the same', async () => {
    const id = await job('listing_set', [await asset()], { qc: pending });
    // The result transaction fails on its verdict write; plain pool queries (the error write, the booking after it) go through.
    const failing = {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await pool.connect();
        return {
          query: (sql: string, values?: unknown[]) => (sql.startsWith('update jobs set qc = qc ||') ? Promise.reject(new Error('write failed')) : client.query(sql, values)),
          release: () => client.release(),
        };
      },
    } as unknown as typeof pool;
    await expect(runQc(failing, answer({ status: 'flagged', reasons: ['deformed'], issues: [], costUsd: 0.0025, provider: 'fal', model: 'm' }), id, opts, read)).rejects.toThrow('write failed');
    expect(await qcOf(id)).toMatchObject({ status: 'error', costUsd: 0.0025, model: 'm' });
    expect((await pool.query(`select usd::text from cost_entries where ref = $1`, [`llm:qc:${id}`])).rows).toEqual([{ usd: '0.0025' }]);
  });

  test('a job no longer listed goes back to unchecked', async () => {
    const id = await job('listing_set', [await asset()], { qc: pending });
    await runQc(pool, answer({ status: 'ok', issues: [], costUsd: 0, provider: 'fal', model: 'm' }), id, { features: [], mock: false }, read);
    expect(await qcOf(id)).toBeNull();
  });

  test('the e2e stand-in flags a product photo named qc-flag and passes any other, at no cost', async () => {
    const flagged = await job('listing_set', [await asset('qc-flag.png')], { isMock: true, qc: pending });
    const ok = await job('listing_set', [await asset('shirt.png')], { isMock: true, qc: pending });
    for (const id of [flagged, ok]) await runQc(pool, fakeChecker, id, { ...opts, mock: true }, read);
    expect(await qcOf(flagged)).toMatchObject({ status: 'flagged', reasons: ['print_changed'] });
    expect(await qcOf(ok)).toMatchObject({ status: 'ok' });
    expect((await pool.query(`select count(*)::int as n from cost_entries where ref like 'llm:qc:%' and job_id = any($1)`, [[flagged, ok]])).rows[0].n).toBe(0);
  });
});
