// The season and niche packs as the server sees them today (lib/seasons.ts with the real clock, no page.clock): the specs assert presence and order from it,
// so they pass whatever day they run. Around Vietnam midnight the server and the spec could see two days: retry once.
import type { Page } from '@playwright/test';
import { packById, type PackId, packState, upcomingSeason } from '../src/lib/seasons';

export const packsNow = () => packState(new Date());
export const seasonNow = () => upcomingSeason(new Date());

/** Whether a pack is picked in the packs group: its chip is pressed, or the select of the other packs holds it. */
export async function packPicked(page: Page, id: PackId): Promise<boolean> {
  const group = page.getByRole('group', { name: 'Bộ mẫu' });
  const chip = group.getByRole('button', { name: packById(id)!.label, exact: true });
  if ((await chip.count()) > 0) return (await chip.getAttribute('aria-pressed')) === 'true';
  return (await group.getByRole('combobox', { name: 'Bộ khác' }).inputValue()) === id;
}
