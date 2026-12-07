// Which migrations of the journal a database has not run, and which `drizzle-kit migrate` will skip in silence (review-unify m4).
// drizzle-kit migrate runs only a migration stamped (journal `when`) after the last one the database ran; an older stamp is skipped with no error. After a
// rebase that renumbers migrations (ERP-13's 0142_erp_link / 0143_session_via behind 0143_store_erp_code, stamp 1799400000000, on main), a database
// that ran the other order can miss one for good. Run it before and after `migrate` on any database that ran a local branch:
//   DATABASE_URL=postgres://... node packages/db/scripts/migrations-check.ts     exit 1 when a migration would be skipped
// A migration counts as run when its file's hash is in drizzle.__drizzle_migrations (what drizzle-kit writes); a renumbered file with the same SQL
// keeps its hash. A run row with the entry's own stamp but another hash means the file changed after it ran: listed as `changed`, not as missing.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

export type Entry = { tag: string; when: number; hash: string };
export type Applied = { hash: string; created_at: number };
export type Report = { pending: Entry[]; skipped: Entry[]; changed: Entry[]; last: number };

/** pending: not run, stamped after the last run (migrate runs it). skipped: not run, stamped at or before it (migrate never will). */
export function check(entries: Entry[], applied: Applied[]): Report {
  const done = new Set(applied.map((a) => a.hash));
  const known = new Set(entries.map((e) => e.hash));
  // stamps of run rows no journal file matches: another version of a file. A row of another entry (two entries on one stamp) never excuses one.
  const stamps = new Set(applied.filter((a) => !known.has(a.hash)).map((a) => Number(a.created_at)));
  const last = applied.reduce((m, a) => Math.max(m, Number(a.created_at)), 0);
  const changed = entries.filter((e) => !done.has(e.hash) && stamps.has(e.when));
  const missing = entries.filter((e) => !done.has(e.hash) && !stamps.has(e.when));
  return { pending: missing.filter((e) => e.when > last), skipped: missing.filter((e) => e.when <= last), changed, last };
}

export function journal(dir = new URL('../migrations/', import.meta.url)): Entry[] {
  const { entries } = JSON.parse(readFileSync(new URL('meta/_journal.json', dir), 'utf8')) as { entries: { tag: string; when: number }[] };
  return entries.map((e) => ({ tag: e.tag, when: e.when, hash: createHash('sha256').update(readFileSync(new URL(`${e.tag}.sql`, dir), 'utf8')).digest('hex') }));
}

async function main() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const applied = (await client.query('select hash, created_at from drizzle.__drizzle_migrations')).rows as Applied[];
    const r = check(journal(), applied);
    console.log(`last run stamp ${r.last}; ${applied.length} run; ${r.pending.length} pending (migrate runs them); ${r.skipped.length} skipped in silence`);
    for (const e of r.pending) console.log(`  pending  ${e.tag} (${e.when})`);
    for (const e of r.changed) console.log(`  changed  ${e.tag} (${e.when}): a row with this stamp ran another version of the file; check its objects by hand`);
    for (const e of r.skipped) console.log(`  SKIPPED  ${e.tag} (${e.when}): stamp at or before the last run; restamp it after ${r.last} or run its SQL by hand`);
    process.exitCode = r.skipped.length ? 1 : 0;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
