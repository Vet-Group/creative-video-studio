import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { LISTING_SHOTS, MOCKUP_PRODUCTS, PET_STYLES } from '@/lib/apps';
import { packChoices } from '@/lib/seasons';
import { ItemChecks } from './AppPage';
import { PackChips } from './PackChips';

const pressed = (html: string) => [...html.matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)</g)].map((m) => [m[2], m[1]]);

test('on 1 December the picker shows "Tất cả" pressed, the three nearest days and a select of the niches and the other seasons', () => {
  const { chips, more } = packChoices(new Date('2026-12-01T12:00:00+07:00'));
  const html = renderToStaticMarkup(<PackChips chips={chips} more={more} value={null} onChange={() => {}} />);
  expect(html).toContain('role="group" aria-label="Bộ mẫu"');
  expect(pressed(html)).toEqual([['Tất cả', 'true'], ['BF &amp; Cyber Monday', 'false'], ['Giáng sinh', 'false'], ['Năm mới', 'false']]);
  expect(html).toContain('aria-label="Bộ khác"');
  expect([...html.matchAll(/<optgroup label="([^"]+)"/g)].map((m) => m[1])).toEqual(['Ngách', 'Mùa khác']);
  expect(html.match(/<option /g)).toHaveLength(1 + more.length);
  expect(html.indexOf('Thú cưng')).toBeLessThan(html.indexOf('Mùa đông')); // the niches first
});

test('a pack from the select leaves every chip unpressed and shows in the select; without `more` there is no select', () => {
  const html = renderToStaticMarkup(<PackChips chips={['christmas']} more={['faith', 'valentines']} value="faith" onChange={() => {}} />);
  expect(pressed(html)).toEqual([['Tất cả', 'false'], ['Giáng sinh', 'false']]);
  expect(html).toMatch(/<select[^>]*data-picked="true"/);
  expect(html).toMatch(/<option value="faith" selected="">/);
  expect(renderToStaticMarkup(<PackChips chips={['christmas']} value="christmas" onChange={() => {}} />)).not.toContain('<select');
});

test('item checks fold what `fold` holds behind one "+N cảnh khác" button, and render as before without it', () => {
  const seasonal = LISTING_SHOTS.filter((s) => s.group === 'seasonal');
  const html = renderToStaticMarkup(<ItemChecks label="Cảnh theo mùa" items={seasonal} picked={['easter']} onChange={() => {}} fold={(id) => id !== 'christmas' && id !== 'easter'} />);
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html).toContain(`aria-expanded="false">+${seasonal.length - 2} cảnh khác</button>`);
  // The pet styles', mockup products' and colours' rows pass no fold: their markup has no button.
  for (const items of [PET_STYLES, MOCKUP_PRODUCTS]) {
    const plain = renderToStaticMarkup(<ItemChecks label="x" items={items} picked={[]} onChange={() => {}} />);
    expect(plain.match(/type="checkbox"/g)).toHaveLength(items.length);
    expect(plain).not.toContain('<button');
  }
});
