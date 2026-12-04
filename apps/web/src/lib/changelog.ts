// The changelog members read on /changelog (the "What's new" page), in plain Vietnamese: what a member can now do and why it matters, not how it was built.
// Every pull request with a change a member or an Admin can notice adds one entry file to changelog-entries/, named after its pull request
// (pr-735.ts), and exporting the entry `satisfies ChangeEntry`. Skip refactors, CI, tests and docs. Older files are named after their `at`
// (20261116-163000.ts for 2026-11-16T16:30:00+07:00); leave them. A new entry's `prs` must hold the number in its file name.
// `at` is the time you write the entry (never in the future), in Vietnam time (+07:00); change it if the release time changes.
// It does not have to be later than the entries already live: the list is sorted by `at`, and a member's seen state is kept per entry.
// `audience: 'admin'` hides the entry from members (and `kind: 'ops'` is only for such entries). Never write secrets, emails,
// staff names or internal host names here. Everything an entry holds is shown to the reader, and an entry shows its `prs` to Admins only.

import { ENTRIES } from './changelog-entries';

export type ChangeKind = 'new' | 'improved' | 'fixed' | 'ops';

export interface ChangeEntry {
  /** When it went live: an ISO time with the Vietnam offset. Unique, as it doubles as the id and the key of the member's seen set. */
  at: string;
  kind: ChangeKind;
  title: string;
  /** One to three short sentences. */
  details: string[];
  /** The page it is about, such as /apps/ai-fashion-model. */
  href?: string;
  /** The sample (Admin > samples upload) holding a screenshot of the change, such as changelog-pr-811.jpg (pnpm changelog-shot uploads it, and with --video a .mp4 of the same name the page plays); shown once uploaded, else the card art of the app or tool `href` opens (lib/changelog-media.ts). */
  media?: string;
  /** The pull requests behind it. */
  prs: number[];
  /** Board items (/feedback/<id>) it answers: each item's page lists it as an update that shipped what was asked. */
  feedback?: string[];
  audience: 'all' | 'admin';
}

/** The id of an entry's card on /changelog, which links such as the account menu's "What's new" jump to: its `at` in digits. */
export const entryAnchor = (at: string): string => `c${at.replace(/\D/g, '')}`;

export const KIND_LABEL: Record<ChangeKind, string> = { new: 'Mới', improved: 'Cải tiến', fixed: 'Sửa lỗi', ops: 'Vận hành' };

/** Every entry, newest first: changelog-entries/index.ts is generated from the entry files (scripts/changelog-index.ts), in file name order. */
export const CHANGELOG: ChangeEntry[] = [...ENTRIES].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
