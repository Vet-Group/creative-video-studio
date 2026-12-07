// scripts/migrations-check.ts (review-unify m4): a migration whose stamp sorts at or before the last one a database ran is reported, not left to drizzle's silence.
import { expect, test } from 'vitest';
import { check, journal } from '../scripts/migrations-check';

const e = (tag: string, when: number) => ({ tag, when, hash: `h-${tag}` });

test('a renumbered branch: the migration stamped before the last run is skipped in silence, the later one is pending', () => {
  // prod ran main's 0142 then 0143_store_erp_code; ERP-13 rebased with its old stamps would sit before it
  const entries = [e('0142_storyboard_api_token', 1799300000000), e('0143_store_erp_code', 1799400000000), e('0144_erp_link', 1799350000000), e('0145_session_via', 1799600000000)];
  const applied = [{ hash: 'h-0142_storyboard_api_token', created_at: 1799300000000 }, { hash: 'h-0143_store_erp_code', created_at: 1799400000000 }];
  const r = check(entries, applied);
  expect(r.skipped.map((x) => x.tag)).toEqual(['0144_erp_link']);
  expect(r.pending.map((x) => x.tag)).toEqual(['0145_session_via']);
  expect(r.changed).toEqual([]);
});

test('two entries on one stamp: the one never run is skipped, never taken for an edited file', () => {
  const r = check([e('0143_store_erp_code', 1799400000000), e('0143_session_via', 1799400000000)], [{ hash: 'h-0143_store_erp_code', created_at: 1799400000000 }]);
  expect([r.skipped.map((x) => x.tag), r.changed]).toEqual([['0143_session_via'], []]);
});

test('a file edited after it ran (same stamp, another hash) is changed, not skipped', () => {
  const r = check([e('a', 1), e('b', 2)], [{ hash: 'h-a', created_at: 1 }, { hash: 'old-b', created_at: 2 }]);
  expect([r.skipped, r.pending, r.changed.map((x) => x.tag)]).toEqual([[], [], ['b']]);
});

test('a database that ran every migration has nothing to report', () => {
  const entries = [e('a', 1), e('b', 2)];
  expect(check(entries, [{ hash: 'h-a', created_at: 1 }, { hash: 'h-b', created_at: 2 }])).toEqual({ pending: [], skipped: [], changed: [], last: 2 });
});

test("the journal's files hash like drizzle-kit's", () => {
  const entries = journal();
  expect(entries.length).toBeGreaterThan(100);
  expect(entries.every((x) => /^[0-9a-f]{64}$/.test(x.hash))).toBe(true);
});
