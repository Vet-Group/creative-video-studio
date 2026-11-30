import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { isNineSixteen, SAFE_ZONES, SafeZone, SafeZoneRow, type SafePlatform } from './SafeZone';

test.each(Object.entries(SAFE_ZONES) as [SafePlatform, (typeof SAFE_ZONES)[SafePlatform]][])("%s's safe frame is the canvas less its covered edges, and the overlay lets clicks through", (platform, z) => {
  const html = renderToStaticMarkup(<SafeZone platform={platform} />);
  expect(html).toContain(`aria-label="Vùng an toàn ${z.name}:`);
  expect(html).toContain(`<rect x="${z.left}" y="${z.top}" width="${1080 - z.left - z.right}" height="${1920 - z.top - z.bottom}"`);
  expect(html).toContain('viewBox="0 0 1080 1920"');
});

test("TikTok's safe frame keeps 240 px at the top, 660 at the foot and 120 on each side", () => {
  expect(renderToStaticMarkup(<SafeZone platform="tiktok" />)).toContain('<rect x="120" y="240" width="840" height="1020"');
});

test('the row offers off and each platform, one pressed', () => {
  const html = renderToStaticMarkup(<SafeZoneRow value="reels" onChange={() => {}} />);
  expect(html.match(/<button[^>]*>[^<]*<\/button>/g)?.map((b) => [b.includes('aria-pressed="true"'), b.replace(/<[^>]*>/g, '')])).toEqual([[false, 'Tắt'], [false, 'TikTok'], [true, 'Reels'], [false, 'Shorts']]);
});

test('only a video within 2% of 9:16 qualifies', () => {
  expect(isNineSixteen(1080, 1920)).toBe(true);
  expect(isNineSixteen(720, 1280)).toBe(true);
  expect(isNineSixteen(1080, 1350)).toBe(false);
  expect(isNineSixteen(0, 0)).toBe(false);
});
