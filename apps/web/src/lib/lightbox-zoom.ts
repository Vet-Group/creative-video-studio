// The lightbox grows from the card that was pressed and, on closing, goes back to it (FLIP with the Web Animations API; transform and opacity only).
// The whole dialog is scaled so its picture lands on the card's thumbnail, which keeps the picture's size and place right and lets the side panel fade in beside it.
// Off under reduced motion; the timings are the --dur-* and --ease-out tokens, the way back faster than the way in.

type Box = { left: number; top: number; width: number; height: number };

/** The `transform` that puts the dialog's picture box (`media`) on the card's thumbnail (`from`): a uniform scale about the dialog's centre, then a move. */
export function zoomTransform(from: Box, media: Box, dialog: Box): string {
  const s = from.width / media.width;
  const [ox, oy] = [dialog.left + dialog.width / 2, dialog.top + dialog.height / 2];
  const dx = from.left + from.width / 2 - ox - s * (media.left + media.width / 2 - ox);
  const dy = from.top + from.height / 2 - oy - s * (media.top + media.height / 2 - oy);
  return `translate(${dx}px, ${dy}px) scale(${s})`;
}

let pressed: EventTarget | null = null;
if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => (pressed = e.target), true);

/** The control that opened the dialog: the focused one (a keyboard open, and a click in most browsers), else what the pointer last pressed (Safari does not focus a clicked button). */
export const openerOf = (dialog: HTMLElement): Element | null => {
  const focus = document.activeElement;
  return focus && focus !== document.body && !dialog.contains(focus) ? focus : pressed instanceof Element ? pressed : null;
};

/** The thumbnail of the card an opener belongs to: its own picture, or the first one within a few levels up. */
export function thumbOf(opener: Element | null): Element | null {
  for (let n = opener, i = 0; n && i < 4; n = n.parentElement, i++) {
    if (n.matches('img, video')) return n;
    const m = n.querySelector('img, video');
    if (m) return m;
  }
  return null;
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name));

/** The thumbnail's box when it is on screen and has a size, else null (then the dialog opens and closes plainly). */
function boxOf(thumb: Element | null): Box | null {
  const r = thumb?.isConnected ? thumb.getBoundingClientRect() : null;
  return r && r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth ? r : null;
}

function grow(dialog: HTMLElement, thumb: Element | null, open: boolean): Animation | null {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const from = boxOf(thumb);
  const media = dialog.querySelector('.lightbox-media')?.getBoundingClientRect();
  if (!from || !media || media.width === 0) return null;
  const small = { transform: zoomTransform(from, media, dialog.getBoundingClientRect()), opacity: 0 };
  const full = { transform: 'none', opacity: 1 };
  const duration = ms(open ? '--dur-base' : '--dur-fast');
  // Closing holds its last frame until the caller removes the dialog; opening needs no hold.
  const timing = { duration, easing: token('--ease-out'), fill: open ? 'none' : 'forwards' } as const;
  // The backdrop fades with it; where the browser cannot animate a pseudo-element it simply stays until the dialog goes.
  try {
    dialog.animate({ opacity: open ? [0, 1] : [1, 0] }, { ...timing, pseudoElement: '::backdrop' });
  } catch {
    // no pseudoElement support
  }
  return dialog.animate(open ? [small, { ...full, offset: 0.4 }, full] : [full, small], timing);
}

/** Grows the freshly opened dialog out of the thumbnail; null when there is nothing to animate. */
export const zoomIn = (dialog: HTMLElement, thumb: Element | null): Animation | null => grow(dialog, thumb, true);
/** Shrinks the open dialog back into the thumbnail; resolves when it has finished, and the caller then closes it. */
export const zoomOut = (dialog: HTMLElement, thumb: Element | null): Animation | null => grow(dialog, thumb, false);
