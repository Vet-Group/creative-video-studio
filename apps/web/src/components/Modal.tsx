'use client';
// A native modal dialog: the browser traps focus, closes on Esc and returns focus to the control that opened it.
import { type ReactNode, useEffect, useRef } from 'react';
import { openerOf, thumbOf, zoomIn, zoomOut } from '@/lib/lightbox-zoom';

const pictureOf = (d: HTMLElement) => d.querySelector('.lightbox-media :is(img, video)')?.getAttribute('src') ?? null;

/** `zoom`: the lightbox grows out of the card that was pressed to open it and, closing on the same picture, goes back into it (lib/lightbox-zoom.ts). */
export function Modal({ open, onClose, label, className, zoom = false, children }: { open: boolean; onClose: () => void; label: string; className?: string; zoom?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Where the press began: a drag from inside (selecting text in a field) that ends on the backdrop is not a backdrop click.
  const pressed = useRef<EventTarget | null>(null);
  const thumb = useRef<Element | null>(null); // the card picture the dialog grew from
  const opened = useRef<string | null>(null); // the picture it opened on: stepping to another one closes plainly
  const leaving = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      thumb.current = zoom ? thumbOf(openerOf(d)) : null; // read before showModal moves the focus
      d.showModal();
      leaving.current = false;
      opened.current = pictureOf(d);
      if (thumb.current) zoomIn(d, thumb.current);
    }
    if (!open && d.open) d.close();
  }, [open, zoom]);
  /** Starts the flight back into the card; null when there is none (not a zoom dialog, another picture shown, reduced motion), and the caller closes at once. */
  function flyBack(): Animation | null {
    const d = ref.current;
    if (!d || leaving.current || !thumb.current || pictureOf(d) !== opened.current) return null;
    const out = zoomOut(d, thumb.current);
    if (out) {
      leaving.current = true;
      d.style.pointerEvents = 'none'; // nothing is pressed while it flies back
    }
    return out;
  }
  // Closing the dialog itself (not unmounting it) hands the focus back to the control that opened it, and its close event then runs onClose.
  const land = (out: Animation) => {
    const done = () => (ref.current?.open ? ref.current.close() : onClose());
    void out.finished.then(done, done);
  };
  function dismiss() {
    const out = flyBack();
    if (out) land(out);
    else onClose();
  }
  // React passes a nested dialog's close event (a photo picker over a form) up the component tree, so only this dialog's own close closes it.
  return (
    <dialog ref={ref} className={className ? `modal ${className}` : 'modal'} aria-label={label} onCancel={(e) => {
        const out = e.target === e.currentTarget ? flyBack() : null;
        if (!out) return; // no flight: the browser closes the dialog as before
        e.preventDefault(); // Esc waits for the flight
        land(out);
      }} onClose={(e) => e.target === e.currentTarget && onClose()} onMouseDown={(e) => (pressed.current = e.target)} onClick={(e) => e.target === e.currentTarget && pressed.current === e.currentTarget && dismiss()}>
      {open && (
        <>
          <button type="button" className="modal-close" aria-label="Đóng" onClick={dismiss}>
            ×
          </button>
          {/* The dialog itself has no padding, so a click whose target is the dialog is a click on the backdrop. */}
          <div className="modal-body">{children}</div>
        </>
      )}
    </dialog>
  );
}
