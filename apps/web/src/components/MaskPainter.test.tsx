import { expect, test, vi } from 'vitest';
import { maskLands } from './MaskPainter';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) })); // the page's imports reach the app router

test('a finished upload becomes the mask only while its dialog is open on the photo it was painted on', () => {
  expect(maskLands(true, 'photo-a', 'photo-a')).toBe(true);
  expect(maskLands(false, 'photo-a', 'photo-a')).toBe(false); // the dialog was closed while it was sent
  expect(maskLands(true, 'photo-a', 'photo-b')).toBe(false); // the photo changed
  expect(maskLands(true, 'photo-a', undefined)).toBe(false); // the photo was removed
});
