import { expect, test } from 'vitest';
import robots from './robots';
import { metadata } from './layout';

test('no page is indexed or followed, and robots.txt disallows everything', () => {
  expect(metadata.robots).toEqual({ index: false, follow: false });
  expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
});

test('a route title gets the app name, and the preview names the app with an absolute icon address', () => {
  expect(metadata.title).toEqual({ default: 'Creative Video Studio', template: '%s · Creative Video Studio' });
  expect(metadata.openGraph).toMatchObject({ siteName: 'Creative Video Studio', type: 'website' });
  expect(metadata.twitter).toEqual({ card: 'summary' });
  expect(new URL('/icons/icon-512.png', metadata.metadataBase!).href).toMatch(/^https?:\/\/[^/]+\/icons\/icon-512\.png$/);
});
