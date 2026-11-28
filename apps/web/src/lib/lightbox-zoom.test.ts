import { expect, test } from 'vitest';
import { zoomTransform } from './lightbox-zoom';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

/** Where the centre of `media` ends up under the transform of a dialog whose own centre is the origin (CSS scales about it, then moves). */
function landing(transform: string, media: ReturnType<typeof box>, dialog: ReturnType<typeof box>) {
  const [dx, dy, s] = transform.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number) as [number, number, number];
  const [ox, oy] = [dialog.left + dialog.width / 2, dialog.top + dialog.height / 2];
  return { x: ox + s * (media.left + media.width / 2 - ox) + dx, y: oy + s * (media.top + media.height / 2 - oy) + dy, width: s * media.width };
}

test('a thumbnail at the picture box centre only scales', () => {
  const t = zoomTransform(box(450, 350, 100, 100), box(0, 0, 1000, 800), box(0, 0, 1000, 800));
  expect(t).toBe('translate(0px, 0px) scale(0.1)');
});

test('the picture box lands on the thumbnail, in size and place, wherever the thumbnail and the side panel are', () => {
  const dialog = box(100, 40, 980, 760);
  const media = box(100, 40, 660, 760); // the picture on the left, a side panel beside it
  const from = box(1200, 600, 160, 213);
  const at = landing(zoomTransform(from, media, dialog), media, dialog);
  expect(at.width).toBeCloseTo(from.width);
  expect(at.x).toBeCloseTo(from.left + from.width / 2);
  expect(at.y).toBeCloseTo(from.top + from.height / 2);
});
