import { expect, test, vi } from 'vitest';
import { hasWhite, maskLands, paint, painterKey, wheelPixels, zoomStep } from './MaskPainter';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) })); // the page's imports reach the app router

test('a finished upload becomes the mask only while its dialog is open on the photo it was painted on', () => {
  expect(maskLands(true, 'photo-a', 'photo-a')).toBe(true);
  expect(maskLands(false, 'photo-a', 'photo-a')).toBe(false); // the dialog was closed while it was sent
  expect(maskLands(true, 'photo-a', 'photo-b')).toBe(false); // the photo changed
  expect(maskLands(true, 'photo-a', undefined)).toBe(false); // the photo was removed
});

test('the painter keys: Ctrl/Cmd+Z undo, with Shift (or Ctrl+Y) redo, [ and ] the size, B and E the tool; none while typing or with Alt', () => {
  const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}, typing = false) =>
    painterKey({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods }, typing);
  expect([key('z', { ctrlKey: true }), key('Z', { metaKey: true, shiftKey: true }), key('y', { ctrlKey: true })]).toEqual(['undo', 'redo', 'redo']);
  expect([key('['), key(']'), key('b'), key('E')]).toEqual(['smaller', 'larger', 'paint', 'erase']);
  expect([key('+'), key('='), key('-'), key('0'), key('-', { ctrlKey: true }), key('=', { metaKey: true })]).toEqual(['zoomIn', 'zoomIn', 'zoomOut', 'fit', null, null]); // Ctrl/Cmd stays the browser's zoom
  expect([key('z'), key('x', { ctrlKey: true }), key('e', {}, true), key('z', { ctrlKey: true }, true), key('[', { altKey: true })]).toEqual([null, null, null, null, null]);
});

test('eraser strokes cut through the highlight on screen and paint black into the mask, in stroke order', () => {
  const log: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, p) => (p in t ? t[p as string] : typeof p === 'string' && ['save', 'restore', 'scale', 'beginPath', 'moveTo', 'lineTo', 'arc'].includes(p) ? () => {} : p === 'stroke' || p === 'fill' ? () => log.push(`${String(t.globalCompositeOperation)} ${String(t.strokeStyle)}`) : undefined),
    set: (t, p, v) => ((t[p as string] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  const strokes = [{ width: 4, points: [[0, 0], [5, 5]] as [number, number][] }, { width: 4, points: [[1, 1]] as [number, number][], erase: true }];
  paint(ctx, strokes, 1, '#ff2d55', null);
  paint(ctx, strokes, 1, '#ffffff', '#000000');
  expect(log).toEqual(['source-over #ff2d55', 'destination-out #ff2d55', 'source-over #ffffff', 'source-over #000000']);
});

test('a mask counts as painted only with a pixel at the worker threshold (128) or above, found in any strip of a tall mask', () => {
  // A 2-pixel-wide mask whose rows are all black except one row whose grey is `g`.
  const mask = (height: number, row: number, g: number) => ({
    getImageData: (_x: number, y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (y + Math.floor(i / 4 / w) === row && i % 4 !== 3 ? g : i % 4 === 3 ? 255 : 0)) }),
  }) as unknown as Pick<CanvasRenderingContext2D, 'getImageData'>;
  expect(hasWhite(mask(600, 590, 255), 2, 600)).toBe(true); // in the third strip
  expect(hasWhite(mask(600, 10, 128), 2, 600)).toBe(true);
  expect(hasWhite(mask(600, 10, 127), 2, 600)).toBe(false); // an eraser's faint edge
});

test('the zoom steps go up and down the list, from a step or from between two after a pinch, and stop at the ends', () => {
  expect([zoomStep(1, 1), zoomStep(1.5, 1), zoomStep(4, 1), zoomStep(1, -1), zoomStep(2, -1)]).toEqual([1.5, 2, 4, 1, 1.5]);
  expect([zoomStep(2.4, 1), zoomStep(2.4, -1)]).toEqual([3, 2]);
});

test('a wheel notch counts as pixels in every unit a browser reports, so one notch is at least one brush step (50 px)', () => {
  expect(wheelPixels({ deltaY: 100, deltaMode: 0 })).toBe(100); // Chromium, a mouse notch
  expect(wheelPixels({ deltaY: 3, deltaMode: 1 })).toBe(120); // Firefox, three lines
  expect(wheelPixels({ deltaY: -1, deltaMode: 2 })).toBe(-800); // a page
});
