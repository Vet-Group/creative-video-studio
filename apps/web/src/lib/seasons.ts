// Season and niche packs: the one calendar the image starters, Create's templates, the listing set's scenes and the hook effects are tagged against.
// A season is active from 42 days before its day (sellers list ahead) to the day after it ends, in Vietnam days; active packs only order lists, and a pick
// filters them, so nothing is ever hidden without one tap. Pure: the server pages read the clock and pass the result down.
import { vnDay } from './lark-prompt';

export type PackId =
  | 'new-year'
  | 'valentines'
  | 'st-patricks'
  | 'easter'
  | 'mothers-day'
  | 'memorial-day'
  | 'fathers-day'
  | 'juneteenth'
  | 'july-4th'
  | 'labor-day'
  | 'grandparents-day'
  | 'orange-shirt-day'
  | 'indigenous-peoples-day'
  | 'halloween'
  | 'veterans-day'
  | 'thanksgiving'
  | 'black-friday'
  | 'christmas'
  | 'winter'
  | 'lent'
  | 'teacher-week'
  | 'nurses-week'
  | 'graduation'
  | 'powwow'
  | 'back-to-school'
  | 'native-heritage-month'
  | 'advent'
  | 'native'
  | 'pets'
  | 'family'
  | 'faith';

export interface Pack {
  id: PackId;
  /** The chip's Vietnamese name, at most 20 characters. */
  label: string;
  kind: 'season' | 'niche';
  /** A day of remembrance: its texts never sell or celebrate (no sale, deal, discount, happy, party or celebrate). */
  tone?: 'memorial';
  /** A season of weeks or months: offered in the select only, never as a chip or the Explore card. */
  range?: true;
  /** The day of year `y` ('MM-DD'); unset for a niche. */
  on?: (y: number) => string;
  /** The last day ('MM-DD'), when the pack spans days; one before `on` falls in the next year. */
  until?: (y: number) => string;
}

const LEAD_DAYS = 42;
const DAY_MS = 86_400_000;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const md = (d: Date) => iso(d).slice(5);
const addDays = (day: string, n: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** The `n`th `weekday` (0 = Sunday) of a month, or the last one with n = -1. */
function nth(y: number, m: number, weekday: number, n: number): Date {
  if (n < 0) {
    const last = utc(y, m + 1, 0);
    return utc(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
  }
  return utc(y, m, 1 + ((weekday - utc(y, m, 1).getUTCDay() + 7) % 7) + (n - 1) * 7);
}

/** Western Easter Sunday (the anonymous Gregorian computus). */
export function easter(y: number): Date {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return utc(y, month, ((h + l - 7 * m + 114) % 31) + 1);
}

const plus = (d: Date, n: number) => md(new Date(d.getTime() + n * DAY_MS));
const thanksgiving = (y: number) => nth(y, 11, 4, 4);
const fixed = (day: string) => () => day;

/** Every pack in table order (ties in rank go by it): the days, then the seasons of weeks or months, then the niches. */
export const PACKS: Pack[] = [
  { id: 'new-year', label: 'Năm mới', kind: 'season', on: fixed('01-01') },
  { id: 'valentines', label: 'Valentine', kind: 'season', on: fixed('02-14') },
  { id: 'st-patricks', label: 'Lễ Thánh Patrick', kind: 'season', on: fixed('03-17') },
  { id: 'easter', label: 'Phục sinh', kind: 'season', on: (y) => md(easter(y)) },
  { id: 'mothers-day', label: 'Ngày của Mẹ', kind: 'season', on: (y) => md(nth(y, 5, 0, 2)) },
  { id: 'memorial-day', label: 'Memorial Day', kind: 'season', tone: 'memorial', on: (y) => md(nth(y, 5, 1, -1)) },
  { id: 'fathers-day', label: 'Ngày của Cha', kind: 'season', on: (y) => md(nth(y, 6, 0, 3)) },
  { id: 'juneteenth', label: 'Juneteenth', kind: 'season', on: fixed('06-19') },
  { id: 'july-4th', label: 'Ngày 4/7', kind: 'season', on: fixed('07-04') },
  { id: 'labor-day', label: 'Labor Day', kind: 'season', on: (y) => md(nth(y, 9, 1, 1)) },
  { id: 'grandparents-day', label: 'Ngày Ông Bà', kind: 'season', on: (y) => plus(nth(y, 9, 1, 1), 6) }, // the Sunday after Labor Day
  { id: 'orange-shirt-day', label: 'Ngày Áo cam', kind: 'season', tone: 'memorial', on: fixed('09-30') },
  { id: 'indigenous-peoples-day', label: 'Ngày Người bản địa', kind: 'season', on: (y) => md(nth(y, 10, 1, 2)) },
  { id: 'halloween', label: 'Halloween', kind: 'season', on: fixed('10-31') },
  { id: 'veterans-day', label: 'Ngày Cựu chiến binh', kind: 'season', tone: 'memorial', on: fixed('11-11') },
  { id: 'thanksgiving', label: 'Lễ Tạ ơn', kind: 'season', on: (y) => md(thanksgiving(y)) },
  { id: 'black-friday', label: 'BF & Cyber Monday', kind: 'season', on: (y) => plus(thanksgiving(y), 1), until: (y) => plus(thanksgiving(y), 4) },
  { id: 'christmas', label: 'Giáng sinh', kind: 'season', on: fixed('12-25') },
  { id: 'winter', label: 'Mùa đông', kind: 'season', range: true, on: fixed('12-01'), until: (y) => md(utc(y + 1, 3, 0)) }, // to the last day of February
  { id: 'lent', label: 'Mùa Chay', kind: 'season', tone: 'memorial', range: true, on: (y) => plus(easter(y), -46), until: (y) => plus(easter(y), -1) },
  { id: 'teacher-week', label: 'Tri ân giáo viên', kind: 'season', range: true, on: (y) => md(nth(y, 5, 1, 1)), until: (y) => plus(nth(y, 5, 1, 1), 4) },
  { id: 'nurses-week', label: 'Tuần điều dưỡng', kind: 'season', range: true, on: fixed('05-06'), until: fixed('05-12') },
  { id: 'graduation', label: 'Mùa tốt nghiệp', kind: 'season', range: true, on: fixed('05-15'), until: fixed('06-15') },
  { id: 'powwow', label: 'Mùa powwow', kind: 'season', range: true, on: fixed('04-01'), until: fixed('08-31') },
  { id: 'back-to-school', label: 'Tựu trường', kind: 'season', range: true, on: fixed('08-01'), until: fixed('09-05') },
  { id: 'native-heritage-month', label: 'Tháng Di sản Bản địa', kind: 'season', range: true, on: fixed('11-01'), until: fixed('11-30') },
  { id: 'advent', label: 'Mùa Vọng', kind: 'season', range: true, on: (y) => adventStart(y), until: fixed('12-24') },
  { id: 'native', label: 'Người Mỹ bản địa', kind: 'niche' },
  { id: 'pets', label: 'Thú cưng', kind: 'niche' },
  { id: 'family', label: 'Gia đình & tên riêng', kind: 'niche' },
  { id: 'faith', label: 'Đức tin Cơ Đốc', kind: 'niche' },
];

/** The first Sunday of Advent: the Sunday on or before 24 December, less three weeks. */
function adventStart(y: number): string {
  const eve = utc(y, 12, 24);
  return plus(eve, -eve.getUTCDay() - 21);
}

export const packById = (id: string): Pack | undefined => PACKS.find((p) => p.id === id);
export const isPackId = (v: unknown): v is PackId => typeof v === 'string' && PACKS.some((p) => p.id === v);

/** A season's window around its day in year `year`, as Vietnam days (YYYY-MM-DD): from 42 days before `on` to the day after its last day. */
export function seasonWindow(p: Pack, year: number): { start: string; on: string; end: string } {
  const on = `${year}-${p.on!(year)}`;
  const last = p.until ? p.until(year) : on.slice(5);
  const until = `${last < on.slice(5) ? year + 1 : year}-${last}`;
  return { start: addDays(on, -LEAD_DAYS), on, end: addDays(until, 1) };
}

/** The windows that could hold `today` or come next. */
const windows = (p: Pack, today: string) => (p.on ? [-1, 0, 1].map((dy) => seasonWindow(p, Number(today.slice(0, 4)) + dy)) : []);

/** How near an active pack is on `today` (a Vietnam day): the days to its day while that is ahead, else the days left in its window; null when not active (a niche never is). */
export function rank(p: Pack, today: string): number | null {
  const r = windows(p, today)
    .filter((w) => w.start <= today && today <= w.end)
    .map((w) => (w.on >= today ? daysBetween(today, w.on) : daysBetween(today, w.end)));
  return r.length ? Math.min(...r) : null;
}

/** The day the pack's next window opens after `today`. */
const nextStart = (p: Pack, today: string) => windows(p, today).map((w) => w.start).filter((s) => s > today).sort()[0] ?? '9999-12-31';

/** The active packs on `today`, nearest first (ties in table order). */
function activeOn(today: string): Pack[] {
  return PACKS.map((p, i) => ({ p, i, r: rank(p, today) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => a.r! - b.r! || a.i - b.i)
    .map((x) => x.p);
}

/**
 * The chips and the rest of a pack picker on `now`: at most three active days (with Black Friday) by rank; then the other active packs, the niches,
 * and the seasons not active, by the day their window opens next.
 */
export function packChoices(now: Date): { chips: PackId[]; more: PackId[] } {
  const today = vnDay(now);
  const active = activeOn(today);
  const chips = active.filter((p) => !p.range).slice(0, 3);
  const later = PACKS.filter((p) => p.kind === 'season' && !active.includes(p)).sort((a, b) => nextStart(a, today).localeCompare(nextStart(b, today)));
  const more = [...active.filter((p) => !chips.includes(p)), ...PACKS.filter((p) => p.kind === 'niche'), ...later];
  return { chips: chips.map((p) => p.id), more: more.map((p) => p.id) };
}

/** The season for Explore's card: the active day nearest ahead (or today), else the next to open; `on` its day and `days` the days to it. */
export function upcomingSeason(now: Date): { id: PackId; label: string; on: string; days: number } {
  const today = vnDay(now);
  const days = PACKS.filter((p) => p.on && !p.range);
  const ahead = days
    .flatMap((p) => windows(p, today).filter((w) => w.start <= today && w.on >= today).map((w) => ({ p, on: w.on })))
    .sort((a, b) => a.on.localeCompare(b.on))[0];
  const next =
    ahead ??
    days
      .flatMap((p) => windows(p, today).filter((w) => w.start > today).map((w) => ({ p, on: w.on, start: w.start })))
      .sort((a, b) => a.start.localeCompare(b.start))[0]!;
  return { id: next.p.id, label: next.p.label, on: next.on, days: daysBetween(today, next.on) };
}

/** What a server page passes to a pack picker: the chips, the rest, the active packs nearest first, and the pack a link asked for (`?pack=`, when valid). */
export interface PackState {
  chips: PackId[];
  more: PackId[];
  active: PackId[];
  pick: PackId | null;
}

export function packState(now: Date, pick?: unknown): PackState {
  return { ...packChoices(now), active: activeOn(vnDay(now)).map((p) => p.id), pick: isPackId(pick) ? pick : null };
}

/**
 * A list in pack order. No pick: every item, those tagged with an active pack first (the nearest of their tags first), the rest in list order.
 * A pick: the items tagged with it, plus those `keep` holds (a picked shot, the chosen effect), in list order.
 */
export function byPacks<T extends { packs?: PackId[] }>(list: T[], active: PackId[], pick: PackId | null, keep?: (t: T) => boolean): T[] {
  if (pick) return list.filter((t) => t.packs?.includes(pick) || keep?.(t));
  const near = (t: T) => Math.min(...(t.packs ?? []).map((p) => active.indexOf(p)).filter((i) => i >= 0));
  return list
    .map((t, i) => ({ t, i, n: near(t) }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((x) => x.t);
}
