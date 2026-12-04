import { expect, test } from 'vitest';
import { entryArt, mayHaveArt, opensTool } from './changelog-media';

const have = new Set(['app-video-edit.jpg', 'app-video-edit.mp4', 'feature-library.jpg', 'changelog-pr-811.webp', 'changelog-pr-813.jpg', 'changelog-pr-813.mp4']);

test("an entry shows its own screenshot first, else its app's card art, else its Explore tool's, else nothing", () => {
  expect(entryArt({ href: '/apps/video-edit', media: 'changelog-pr-811.webp' }, have)).toEqual({ video: null, poster: '/api/samples/changelog-pr-811.webp' });
  expect(entryArt({ media: 'changelog-pr-813.jpg' }, have)).toEqual({ video: '/api/samples/changelog-pr-813.mp4', poster: '/api/samples/changelog-pr-813.jpg' });
  // A screenshot not uploaded yet falls through to the app's art.
  expect(entryArt({ href: '/apps/video-edit', media: 'changelog-pr-812.webp' }, have)?.poster).toBe('/api/samples/app-video-edit.jpg');
  expect(entryArt({ href: '/apps/video-edit?tab=history' }, have)).toEqual({ video: '/api/samples/app-video-edit.mp4', poster: '/api/samples/app-video-edit.jpg' });
  expect(entryArt({ href: '/library?kind=products' }, have)).toEqual({ video: null, poster: '/api/samples/feature-library.jpg' });
  // Before the samples load, a tool falls back to its built-in poster; an app without art and a page with none show nothing.
  expect(entryArt({ href: '/library' }, new Set())?.poster).toBe('/artwork/explore-library.svg');
  expect(entryArt({ href: '/apps/video-edit' }, new Set())).toBeNull();
  expect(entryArt({ href: '/feedback' }, have)).toBeNull();
  expect(entryArt({}, have)).toBeNull();
});

test('"Thử ngay" goes with an app or a creation tool, "Mở trang" with any other page', () => {
  expect(opensTool('/apps/video-edit')).toBe(true);
  expect(opensTool('/create')).toBe(true);
  expect(opensTool('/marketing-studio#advanced')).toBe(true);
  expect(opensTool('/apps')).toBe(true);
  expect(opensTool('/library')).toBe(false);
  expect(opensTool('/feedback')).toBe(false);
});

test('an entry keeps a picture box while the samples load only when it can have a picture', () => {
  expect(mayHaveArt({ media: 'changelog-pr-1.jpg' })).toBe(true);
  expect(mayHaveArt({ href: '/apps/character-swap?x=1' })).toBe(true);
  expect(mayHaveArt({ href: '/try-on#c1' })).toBe(true);
  expect(mayHaveArt({ href: '/apps/no-such-app' })).toBe(false);
  expect(mayHaveArt({ href: '/changelog' })).toBe(false);
  expect(mayHaveArt({})).toBe(false);
});
