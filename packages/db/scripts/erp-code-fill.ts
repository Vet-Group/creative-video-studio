// Fill stores.erp_code from VET ERP's store map (owner decision, 2026-12-07), once, for the stores ERP already maps by id.
//   node packages/db/scripts/erp-code-fill.ts --map map.json            preview: what would be set, and what is left (the default)
//   node packages/db/scripts/erp-code-fill.ts --map map.json --apply    sets it, in one transaction, audited `store.erp_code` (no actor: the script)
// map.json: ERP's VET Sales Store Profile rows, [{ "code": "BLACK-VOICE", "video_store_id": "<Video store id>" | null, "pod_store_id": "<POD id>" | null }]
// (scripts/erp-code-fill.sh writes it from ERP dev). DATABASE_URL names the database. Back it up first. Only sets a store with no ERP code yet;
// never renames, re-creates or removes a store, never matches by name, never overwrites a code already set.
import { readFileSync } from 'node:fs';
import pg from 'pg';

export type ErpRow = { code: string; video_store_id?: string | null; pod_store_id?: string | null };
export type ToolStore = { id: string; name: string; code: string; erp_code: string | null };
export type Plan = {
  set: { id: string; name: string; erpCode: string; by: 'id' | 'pod_code' }[];
  already: { id: string; erpCode: string }[];
  conflict: { erpCode: string; id: string; reason: string }[];
  missing: { erpCode: string; videoId: string | null; podId: string | null }[];
  unlinked: { id: string; name: string }[];
};

/** What the fill would do: each ERP row to the store holding its code, else by Video's id, else by POD's id (a store's code); refusing doubles. */
export function plan(rows: ErpRow[], stores: ToolStore[]): Plan {
  const out: Plan = { set: [], already: [], conflict: [], missing: [], unlinked: [] };
  const byErp = new Map(stores.filter((s) => s.erp_code).map((s) => [s.erp_code!, s]));
  const picks = new Map<string, { row: ErpRow; store: ToolStore; by: 'id' | 'pod_code' }[]>();
  for (const row of rows) {
    const code = row.code?.trim();
    if (!code) continue;
    const held = byErp.get(code);
    if (held) { out.already.push({ id: held.id, erpCode: code }); continue; }
    const byId = row.video_store_id ? stores.find((s) => s.id === row.video_store_id) : undefined;
    const byPod = !byId && row.pod_store_id ? stores.find((s) => s.code === row.pod_store_id) : undefined;
    const store = byId ?? byPod;
    if (!store) { out.missing.push({ erpCode: code, videoId: row.video_store_id ?? null, podId: row.pod_store_id ?? null }); continue; }
    if (store.erp_code) { out.conflict.push({ erpCode: code, id: store.id, reason: `store already linked to ${store.erp_code}` }); continue; }
    picks.set(store.id, [...(picks.get(store.id) ?? []), { row: { ...row, code }, store, by: byId ? 'id' : 'pod_code' }]);
  }
  for (const [id, list] of picks) {
    if (list.length > 1) { for (const p of list) out.conflict.push({ erpCode: p.row.code, id, reason: `${list.length} ERP stores point at it: ${list.map((x) => x.row.code).join(', ')}` }); continue; }
    out.set.push({ id, name: list[0]!.store.name, erpCode: list[0]!.row.code, by: list[0]!.by });
  }
  const linked = new Set([...out.set.map((s) => s.id), ...stores.filter((s) => s.erp_code).map((s) => s.id)]);
  out.unlinked = stores.filter((s) => !linked.has(s.id)).map((s) => ({ id: s.id, name: s.name }));
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const mapAt = args[args.indexOf('--map') + 1];
  if (!args.includes('--map') || !mapAt) throw new Error('usage: erp-code-fill.ts --map <map.json | -> [--apply] [--workspace ws_vet]');
  const apply = args.includes('--apply');
  const workspace = args.includes('--workspace') ? args[args.indexOf('--workspace') + 1]! : 'ws_vet';
  const rows = JSON.parse(readFileSync(mapAt === '-' ? 0 : mapAt, 'utf8')) as ErpRow[];
  if (!Array.isArray(rows)) throw new Error('the map must be a JSON array');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin');
    const stores = (await client.query<ToolStore>('select id, name, code, erp_code from stores where workspace_id = $1 order by name, id for update', [workspace])).rows;
    const p = plan(rows, stores);
    console.log(JSON.stringify({ database: new URL(url).pathname.slice(1), workspace, mode: apply ? 'apply' : 'preview', ...p, counts: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.length])) }, null, 2));
    if (!apply) { await client.query('rollback'); return; }
    for (const s of p.set) {
      const r = await client.query('update stores set erp_code = $2 where id = $1 and erp_code is null', [s.id, s.erpCode]);
      if (r.rowCount !== 1) throw new Error(`store ${s.id} changed under the fill`);
      await client.query(`insert into audit_entries (actor_id, action, target, old_value, new_value) values (null, 'store.erp_code', $1, $2, $3)`,
        [`store:${s.id}`, { erpCode: null }, { erpCode: s.erpCode, via: 'erp-code-fill', by: s.by }]);
    }
    await client.query('commit');
    console.log(`set ${p.set.length} store(s)`);
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
