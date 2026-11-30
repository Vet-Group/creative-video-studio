import { describe, expect, it } from 'vitest';
import { HOOK_EFFECTS } from './apps';
import { STARTERS } from './prompt-starters';
import { byPacks, easter, isPackId, PACKS, type PackId, packById, packChoices, packState, rank, seasonWindow, upcomingSeason } from './seasons';

const at = (day: string) => new Date(`${day}T12:00:00+07:00`);
const dayOf = (id: PackId, y: number) => seasonWindow(packById(id)!, y).on;
const active = (id: PackId, day: string) => rank(packById(id)!, day) !== null;

describe('the pack calendar', () => {
  it('has 27 seasons and 4 niches with unique ids and short Vietnamese labels', () => {
    expect(PACKS.filter((p) => p.kind === 'season')).toHaveLength(27);
    expect(PACKS.filter((p) => p.kind === 'niche').map((p) => p.id)).toEqual(['native', 'pets', 'family', 'faith']);
    expect(new Set(PACKS.map((p) => p.id)).size).toBe(PACKS.length);
    expect(new Set(PACKS.map((p) => p.label)).size).toBe(PACKS.length);
    for (const p of PACKS) expect(p.label.length).toBeLessThanOrEqual(20);
    expect(PACKS.filter((p) => p.tone === 'memorial').map((p) => p.id).sort()).toEqual(['lent', 'memorial-day', 'orange-shirt-day', 'veterans-day']);
  });

  it('computes the movable days', () => {
    expect([2026, 2027, 2028].map((y) => easter(y).toISOString().slice(0, 10))).toEqual(['2026-04-05', '2027-03-28', '2028-04-16']);
    expect(seasonWindow(packById('lent')!, 2027)).toMatchObject({ on: '2027-02-10' }); // Ash Wednesday
    expect([2026, 2027, 2028].map((y) => dayOf('thanksgiving', y))).toEqual(['2026-11-26', '2027-11-25', '2028-11-23']);
    expect(dayOf('mothers-day', 2027)).toBe('2027-05-09');
    expect(dayOf('memorial-day', 2027)).toBe('2027-05-31');
    expect(seasonWindow(packById('teacher-week')!, 2027)).toMatchObject({ on: '2027-05-03', end: '2027-05-08' }); // Monday to Friday, then the day after
    expect(dayOf('labor-day', 2027)).toBe('2027-09-06');
    expect(dayOf('grandparents-day', 2027)).toBe('2027-09-12');
    expect(dayOf('indigenous-peoples-day', 2027)).toBe('2027-10-11');
    expect(dayOf('advent', 2026)).toBe('2026-11-29');
    expect(dayOf('advent', 2033)).toBe('2033-11-27');
    expect(seasonWindow(packById('black-friday')!, 2026)).toEqual({ start: '2026-10-16', on: '2026-11-27', end: '2026-12-01' }); // to Cyber Monday 30/11
    expect(seasonWindow(packById('winter')!, 2027)).toMatchObject({ on: '2027-12-01', end: '2028-03-01' }); // through 29 February of a leap year
  });

  it('opens a window 42 days ahead, in Vietnam days, and closes it the day after', () => {
    expect(active('new-year', '2026-12-31')).toBe(true);
    expect(active('new-year', '2027-01-02')).toBe(true);
    expect(active('new-year', '2027-01-03')).toBe(false);
    expect(packChoices(new Date('2026-11-12T17:00:00Z')).chips).toContain('christmas'); // midnight of 13 November in Vietnam
    expect(packChoices(new Date('2026-11-12T16:59:59Z')).chips).not.toContain('christmas');
    expect(rank(packById('pets')!, '2026-11-30')).toBeNull(); // a niche is never active
  });

  it('offers the nearest days as chips and the rest in the select', () => {
    expect(packChoices(at('2026-11-30')).chips).toEqual(['black-friday', 'christmas', 'new-year']);
    expect(packChoices(at('2026-12-01')).chips).toEqual(['black-friday', 'christmas', 'new-year']); // Black Friday ranks 0 on its last window day
    const { chips, more } = packChoices(at('2026-11-30'));
    expect([...chips, ...more].sort()).toEqual(PACKS.map((p) => p.id).sort());
    expect(more.slice(0, 3)).toEqual(['winter', 'native-heritage-month', 'advent']); // the active seasons of weeks first, nearest first (ties in table order)
    expect(more.indexOf('native')).toBeLessThan(more.indexOf('valentines')); // then the niches, then what opens next
    expect(more.indexOf('valentines')).toBeLessThan(more.indexOf('easter'));
    for (const d of ['2026-01-15', '2026-05-10', '2026-08-20', '2026-10-01']) for (const id of packChoices(at(d)).chips) expect(packById(id)!.range).toBeUndefined();
  });

  it('names the day ahead for Explore, today at 0, and the next to open when none is active', () => {
    expect(upcomingSeason(at('2026-11-30'))).toEqual({ id: 'christmas', label: 'Giáng sinh', on: '2026-12-25', days: 25 });
    expect(upcomingSeason(at('2026-12-25'))).toMatchObject({ id: 'christmas', days: 0 });
    expect(upcomingSeason(at('2026-12-26'))).toMatchObject({ id: 'new-year', on: '2027-01-01', days: 6 });
    for (let d = 0; d < 366; d++) expect(upcomingSeason(new Date(Date.UTC(2027, 0, 1) + d * 86_400_000)).days).toBeGreaterThanOrEqual(0);
  });

  it('reads a ?pack= value only when it names a pack', () => {
    expect(packState(at('2026-11-30'), 'valentines').pick).toBe('valentines');
    expect(packState(at('2026-11-30'), 'nope').pick).toBeNull();
    expect(packState(at('2026-11-30'), ['valentines']).pick).toBeNull();
    expect(isPackId('faith')).toBe(true);
    expect(packState(at('2026-11-30')).active.slice(0, 4)).toEqual(['black-friday', 'winter', 'native-heritage-month', 'christmas']);
  });
});

describe('byPacks', () => {
  const order = (day: string, list: { packs?: PackId[]; label: string }[]) => byPacks(list, packState(at(day)).active, null).map((s) => s.label);

  it('lists every image starter, the ones in season first, and filters by a pick', () => {
    const dec = order('2026-12-28', STARTERS.image!);
    expect(dec).toHaveLength(STARTERS.image!.length);
    expect(dec.indexOf('Phố tuyết')).toBeLessThan(dec.indexOf('Studio nền trắng'));
    const jul = order('2027-07-01', STARTERS.image!);
    expect(jul).toHaveLength(STARTERS.image!.length);
    expect(jul.indexOf('Phòng Giáng sinh')).toBeGreaterThan(jul.indexOf('Studio nền trắng'));
    const picked = byPacks(STARTERS.image!, [], 'valentines');
    expect(picked.length).toBeGreaterThanOrEqual(2);
    for (const s of picked) expect(s.packs).toContain('valentines');
  });

  it('orders the hook effects by season and keeps the chosen one under a filter', () => {
    const ids = (day: string) => byPacks(HOOK_EFFECTS, packState(at(day)).active, null).map((e) => e.id);
    expect(ids('2026-12-24').slice(0, 2)).toEqual(['snow-globe', 'gift-unwrap']);
    expect(ids('2027-02-01')[0]).toBe('heart-pop');
    for (const d of ['2026-12-24', '2027-02-01', '2027-07-01']) expect(ids(d)).toHaveLength(HOOK_EFFECTS.length);
    expect(byPacks(HOOK_EFFECTS, [], 'halloween', (e) => e.id === 'melt').map((e) => e.id)).toEqual(['melt', 'spooky-fog']);
  });
});
