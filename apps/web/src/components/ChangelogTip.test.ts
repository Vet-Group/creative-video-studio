import { expect, test } from 'vitest';
import type { ChangeEntry } from '@/lib/changelog';
import { featureTips } from '@/lib/changelog-seen';
import { tipFor } from './ChangelogTip';

const entry = (at: string, kind: ChangeEntry['kind'], href?: string): ChangeEntry => ({ at, kind, href, title: at, details: ['x'], prs: [1], audience: 'all' });
const newest = entry('2026-12-02T10:00:00+07:00', 'new', '/apps/angle-grid?from=x');
const older = entry('2026-11-30T10:00:00+07:00', 'new', '/apps/angle-grid');
const entries = [entry('2026-12-03T10:00:00+07:00', 'improved', '/apps/angle-grid'), newest, older];
const day = (d: number) => Date.parse('2026-12-02T10:00:00+07:00') + d * 86_400_000;

test('the tip is the newest new entry for this page, under 14 days old, not closed, and never on the changelog page', () => {
  expect(tipFor(entries, '/apps/angle-grid', [], day(1))).toBe(newest);
  expect(tipFor(entries, '/apps/angle-grid', [newest.at], day(1))).toBeNull(); // closing it closes the page's card, not only that entry
  expect(tipFor([older], '/apps/angle-grid', [], day(1))).toBe(older);
  expect(tipFor(entries, '/apps/angle-grid', [], day(14))).toBeNull();
  expect(tipFor(entries, '/apps/area-fix', [], day(1))).toBeNull();
  expect(tipFor([entry('2026-12-02T10:00:00+07:00', 'new', '/changelog')], '/changelog', [], day(1))).toBeNull();
});

test('the layout passes every new entry with a page from the last two weeks, however many newer entries came after it', () => {
  const fixes = Array.from({ length: 12 }, (_, i) => entry(`2026-12-0${(i % 9) + 3}T0${i % 10}:00:00+07:00`, 'fixed', '/apps/angle-grid'));
  expect(featureTips([...fixes, newest, older, entry('2026-12-01T10:00:00+07:00', 'new')], day(1))).toEqual([newest, older]);
  expect(featureTips([newest], day(14))).toEqual([]);
});
