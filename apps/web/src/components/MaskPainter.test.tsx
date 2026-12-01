import { expect, test, vi } from 'vitest';
import { maskIsStale, maskLands } from './MaskPainter';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) })); // the page's imports reach the app router

test('a mask goes when only its photo changes, and stays when a refill brings a new photo and a new mask together', () => {
  const was = { photo: 'photo-a', mask: 'mask-a' };
  expect(maskIsStale(was, { photo: 'photo-b', mask: 'mask-a' })).toBe(true); // another photo, the old mask
  expect(maskIsStale(was, { photo: undefined, mask: 'mask-a' })).toBe(true); // the photo removed
  expect(maskIsStale(was, { photo: 'photo-b', mask: 'mask-b' })).toBe(false); // a refill (reuse): photo B and mask B over photo A and mask A
  expect(maskIsStale({ photo: 'photo-a', mask: undefined }, { photo: 'photo-b', mask: 'mask-b' })).toBe(false); // a refill over an empty mask slot
  expect(maskIsStale(was, { photo: 'photo-a', mask: 'mask-b' })).toBe(false); // painted again on the same photo
  expect(maskIsStale(was, { photo: 'photo-b', mask: undefined })).toBe(false); // nothing to clear
});

test('a finished upload becomes the mask only while its dialog is open on the photo it was painted on', () => {
  expect(maskLands(true, 'photo-a', 'photo-a')).toBe(true);
  expect(maskLands(false, 'photo-a', 'photo-a')).toBe(false); // the dialog was closed while it was sent
  expect(maskLands(true, 'photo-a', 'photo-b')).toBe(false); // the photo changed
  expect(maskLands(true, 'photo-a', undefined)).toBe(false); // the photo was removed
});
