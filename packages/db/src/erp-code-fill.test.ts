// The erp_code fill (scripts/erp-code-fill.ts): which store each ERP row links, the doubles it refuses, and the migration it needs (0143) on a
// database that already has stores, against a disposable database on the compose Postgres.
import pg from 'pg';
import { afterAll, expect, test } from 'vitest';
import { plan, type ToolStore } from '../scripts/erp-code-fill';
import { createTestDatabase } from './testing';

const stores: ToolStore[] = [
  { id: 'uuid-bv', name: 'Empower Black Voice', code: 'BV', erp_code: null },
  { id: 'uuid-hue', name: 'Huenia', code: 'HUE', erp_code: null },
  { id: 'uuid-etsy', name: 'Etsy', code: 'pod-etsy', erp_code: null },
  { id: 'uuid-done', name: 'Done', code: 'D', erp_code: 'DONE' },
  { id: 'uuid-lone', name: 'BLACK-VOICE', code: 'LONE', erp_code: null },
];

test('by Video id, then by POD id; already linked kept; a store two ERP rows point at, or linked elsewhere, is refused; never by name', () => {
  const p = plan([
    { code: 'BLACK-VOICE', video_store_id: 'uuid-bv', pod_store_id: 'pod-bv' },
    { code: 'HUENIA', video_store_id: 'uuid-hue' },
    { code: 'ETSY', video_store_id: null, pod_store_id: 'pod-etsy' },
    { code: 'DONE', video_store_id: 'uuid-x' },
    { code: 'OTHER', video_store_id: 'uuid-done' },
    { code: 'TIKTOK', video_store_id: null, pod_store_id: null },
    { code: 'A', video_store_id: 'uuid-lone' },
    { code: 'B', video_store_id: 'uuid-lone' },
  ], stores);
  expect(p.set).toEqual([
    { id: 'uuid-bv', name: 'Empower Black Voice', erpCode: 'BLACK-VOICE', by: 'id' },
    { id: 'uuid-hue', name: 'Huenia', erpCode: 'HUENIA', by: 'id' },
    { id: 'uuid-etsy', name: 'Etsy', erpCode: 'ETSY', by: 'pod_code' },
  ]);
  expect(p.already).toEqual([{ id: 'uuid-done', erpCode: 'DONE' }]);
  expect(p.conflict.map((c) => [c.erpCode, c.id])).toEqual([['OTHER', 'uuid-done'], ['A', 'uuid-lone'], ['B', 'uuid-lone']]);
  expect(p.missing).toEqual([{ erpCode: 'TIKTOK', videoId: null, podId: null }]);
  expect(p.unlinked).toEqual([{ id: 'uuid-lone', name: 'BLACK-VOICE' }]);
});

const db = await createTestDatabase();
afterAll(() => db.drop());

test('0143 only adds a null, unique erp_code; the stores stay as they were', async () => {
  const c = new pg.Client({ connectionString: db.url });
  await c.connect();
  try {
    await c.query(`insert into stores (id, name, code, workspace_id) values ('s1', 'One', 'C1', 'ws_vet'), ('s2', 'Two', 'C2', 'ws_vet')`);
    expect((await c.query('select id, name, code, erp_code from stores order by id')).rows).toEqual([
      { id: 's1', name: 'One', code: 'C1', erp_code: null }, { id: 's2', name: 'Two', code: 'C2', erp_code: null },
    ]);
    await c.query(`update stores set erp_code = 'ONE' where id = 's1'`);
    await expect(c.query(`update stores set erp_code = 'ONE' where id = 's2'`)).rejects.toMatchObject({ code: '23505' });
  } finally {
    await c.end();
  }
});
