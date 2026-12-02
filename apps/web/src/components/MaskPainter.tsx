'use client';
// The brush of the area fix app (lib/apps.ts, the slot marked `mask`): the member paints over the wrong area of the photo in a dialog, and the strokes become the mask the model redraws,
// white on black at the photo's own size, uploaded as an asset like any input. The mask is never a file the member makes.
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { thumbUrl } from '@/lib/api';
import { useHydrated } from '@/lib/use-hydrated';
import { Icon } from './Icon';
import { type Img, uploadError, uploadImages } from './image-tools';
import { Modal } from './Modal';
import styles from './MaskPainter.module.css';

/** The brush widths as a share of the photo's longer side, so a stroke covers the same part of a photo of any size. */
const BRUSHES = [['Nhỏ', 0.015], ['Vừa', 0.04], ['Lớn', 0.09]] as const;
/** The longer side the highlight is drawn at; the mask itself is drawn at the photo's size. */
const SHOW_SIDE = 1280;
const HIGHLIGHT = '#ff2d55';
/** The zoom steps of the + and − buttons and keys; two fingers zoom anywhere between the first and the last. */
const ZOOMS = [1, 1.5, 2, 3, 4] as const;
const MAX_ZOOM = ZOOMS.at(-1)!;
/** The next zoom step up (`dir` 1) or down (-1) from `z`, which a pinch may have left between two steps. */
export const zoomStep = (z: number, dir: 1 | -1): number =>
  dir > 0 ? (ZOOMS.find((s) => s > z + 0.01) ?? MAX_ZOOM) : ([...ZOOMS].reverse().find((s) => s < z - 0.01) ?? 1);

type Stroke = { width: number; points: [number, number][]; erase?: boolean };

/**
 * The strokes in order, with their coordinates (the photo's pixels) scaled by `scale`. A tap is a dot. Paint strokes use `color`; eraser strokes use `eraseColor`,
 * or, when it is null (the on-screen highlight), cut through what is drawn so far.
 */
export function paint(ctx: CanvasRenderingContext2D, strokes: Stroke[], scale: number, color: string, eraseColor: string | null): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { width, points, erase } of strokes) {
    const ink = erase ? (eraseColor ?? color) : color;
    ctx.globalCompositeOperation = erase && eraseColor === null ? 'destination-out' : 'source-over';
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(points[0]![0], points[0]![1], width / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.moveTo(...points[0]!);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Whether a white-on-black mask has a pixel at least half white: the worker keeps mask pixels from 128 up (apps/worker real-providers), so the faint edges an eraser
 * leaves do not count. Read in strips, so a large photo's mask is not copied out whole.
 */
export function hasWhite(ctx: Pick<CanvasRenderingContext2D, 'getImageData'>, width: number, height: number): boolean {
  for (let y = 0; y < height; y += 256) {
    const d = ctx.getImageData(0, y, width, Math.min(256, height - y)).data;
    for (let i = 0; i < d.length; i += 4) if (d[i]! >= 128) return true;
  }
  return false;
}

export type PainterKey = 'undo' | 'redo' | 'smaller' | 'larger' | 'paint' | 'erase' | 'zoomIn' | 'zoomOut' | 'fit';
/** A wheel event's vertical move in pixels: Firefox reports lines (deltaMode 1) and some mice pages (2), Chromium pixels. */
export const wheelPixels = (e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>) => e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);

/**
 * The painter's keys, as in drawing apps: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, [ and ] the brush size, B paint, E erase, + and − zoom, 0 the whole photo.
 * Not while typing in a text box; Ctrl with + or − stays the browser's own zoom.
 */
export function painterKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, typing: boolean): PainterKey | null {
  if (typing || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) return key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : null;
  const keys: Record<string, PainterKey> = { '[': 'smaller', ']': 'larger', b: 'paint', e: 'erase', '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '0': 'fit' };
  return keys[key] ?? null;
}

/** Whether a finished upload may still become the slot's mask: the dialog it was painted in is still open, on the photo it was painted on (the member may have closed it, or changed the photo, while it was sent). */
export const maskLands = (open: boolean, paintedOn: string, photoNow: string | undefined): boolean => open && paintedOn === photoNow;

/** The photo under a canvas the member paints on with the mouse, a finger or a pen, a size and the buttons to undo; "Xong" hands the finished mask, with the photo it was painted on, to `onDone`. */
function Painter({ photo, onDone }: { photo: Img; onDone: (mask: Img, paintedOn: string) => void }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [brush, setBrush] = useState(1);
  const [erasing, setErasing] = useState(false);
  const [peek, setPeek] = useState(false); // the highlight hidden while "see the photo" is held
  const [count, setCount] = useState(0); // strokes made, for the buttons and to redraw after an undo or a redo
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const strokes = useRef<Stroke[]>([]);
  const undone = useRef<Stroke[]>([]); // what redo brings back; a new stroke empties it
  const drawing = useRef<Stroke | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [spaceHeld, setSpaceHeld] = useState(false); // Space held: a mouse or pen drag moves the zoomed photo instead of painting
  const stage = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null); // scrolls the zoomed photo; its view carries the zoom as --z
  const view = useRef<HTMLDivElement>(null);
  const zoomNow = useRef(1); // the zoom a pinch works from, set before React renders it
  const pointers = useRef(new Map<number, { clientX: number; clientY: number }>()); // the pointers down on the photo
  const pinch = useRef<{ dist: number; zoom: number; fx: number; fy: number } | null>(null); // two fingers: their distance and the photo point between them when they came down
  const pinched = useRef(false); // after two fingers, the one left does not paint until all are lifted
  const drag = useRef<{ clientX: number; clientY: number; left: number; top: number } | null>(null); // a Space or middle-button drag moving the photo
  const over = useRef(false); // a mouse or pen is over the photo
  const ring = useRef<HTMLDivElement>(null); // the brush outline that follows a mouse or pen
  const pointer = useRef<{ clientX: number; clientY: number; pointerType: string } | null>(null); // where the outline was last put
  const live = useRef(true); // false once the dialog is closed or the photo changed (the painter is then unmounted)
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const headId = useId();
  const helpId = useId();
  const sizeName = useId();
  const sizeLabel = useId();
  const toolName = useId();
  const toolLabel = useId();
  const scale = size ? Math.min(1, SHOW_SIDE / Math.max(size.width, size.height)) : 1;

  /** Draws every stroke, the one in progress too, as a highlight on the canvas (which the page fades over the photo, so crossing strokes do not darken). */
  function show() {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !canvas.current) return;
    ctx.clearRect(0, 0, canvas.current.width, canvas.current.height);
    paint(ctx, drawing.current ? [...strokes.current, drawing.current] : strokes.current, scale, HIGHLIGHT, null);
  }
  // Setting a canvas's size clears it, so the strokes are drawn again once it has one and after every undo.
  useLayoutEffect(show, [size, count]);

  const brushWidth = (i: number) => BRUSHES[i]![1] * Math.max(size?.width ?? 0, size?.height ?? 0); // in the photo's pixels
  const at = (r: DOMRect, e: { clientX: number; clientY: number }): [number, number] => [((e.clientX - r.left) / r.width) * size!.width, ((e.clientY - r.top) / r.height) * size!.height];
  /** Puts the brush outline under a mouse or pen at the brush's real width on screen; a finger hides it (there is no hover, and the finger covers it). */
  function follow(e: { clientX: number; clientY: number; pointerType: string }) {
    const el = ring.current;
    if (!el || !size || !canvas.current) return;
    pointer.current = e;
    if (e.pointerType === 'touch') return void (el.hidden = true);
    // The outline sits on the stage, which does not zoom; the canvas's own box gives the brush's width on screen at the present zoom.
    const r = canvas.current.getBoundingClientRect();
    const s = stage.current!.getBoundingClientRect();
    const d = brushWidth(brush) * (r.width / size.width);
    Object.assign(el.style, { width: `${d}px`, height: `${d}px`, transform: `translate(${e.clientX - s.left - d / 2}px, ${e.clientY - s.top - d / 2}px)` });
    el.hidden = false;
  }
  // A size picked by key or radio, or a new zoom, redraws the outline where the pointer rests, so a click without moving covers what the outline shows.
  useLayoutEffect(() => void (pointer.current && !ring.current?.hidden && follow(pointer.current)), [brush, zoom]);

  /** Where a point on screen falls on the photo, as shares of its width and height at the present zoom. */
  function under(clientX: number, clientY: number) {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    return { fx: (clientX - r.left + el.scrollLeft) / (el.clientWidth * zoomNow.current), fy: (clientY - r.top + el.scrollTop) / (el.clientHeight * zoomNow.current) };
  }
  /** Zooms to `z` (kept within the steps) with the photo point (fx, fy) under the screen point (clientX, clientY): a pinch moves the photo with the fingers, a button keeps the middle still. */
  function zoomTo(z: number, fx: number, fy: number, clientX: number, clientY: number) {
    const el = scroller.current;
    if (!el || !view.current) return;
    const next = Math.min(MAX_ZOOM, Math.max(1, z));
    zoomNow.current = next;
    view.current.style.setProperty('--z', String(next)); // at once, so the scroll below already has the new room
    const r = el.getBoundingClientRect();
    el.scrollLeft = fx * el.clientWidth * next - (clientX - r.left);
    el.scrollTop = fy * el.clientHeight * next - (clientY - r.top);
    setZoom(next);
  }
  function zoomBy(dir: 1 | -1 | 0) {
    const el = scroller.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const [cx, cy] = [r.left + el.clientWidth / 2, r.top + el.clientHeight / 2];
    const { fx, fy } = under(cx, cy);
    zoomTo(dir === 0 ? 1 : zoomStep(zoomNow.current, dir), fx, fy, cx, cy);
  }
  const between = () => {
    const [a, b] = [...pointers.current.values()] as [{ clientX: number; clientY: number }, { clientX: number; clientY: number }];
    return { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 };
  };

  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (!size || busy) return;
    pointers.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
    // A second finger turns the touch into a pinch: the stroke the first one began is dropped, as in drawing apps.
    if (e.pointerType === 'touch' && pointers.current.size === 2) {
      drawing.current = null;
      show();
      const m = between();
      pinch.current = { dist: m.dist, zoom: zoomNow.current, ...under(m.clientX, m.clientY) };
      pinched.current = true;
      return;
    }
    if (pinched.current || pointers.current.size > 1) return;
    if (e.pointerType !== 'touch' && (spaceHeld || e.button === 1)) {
      e.preventDefault(); // no autoscroll from the middle button
      drag.current = { clientX: e.clientX, clientY: e.clientY, left: scroller.current!.scrollLeft, top: scroller.current!.scrollTop };
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drawing.current = { width: brushWidth(brush), points: [at(e.currentTarget.getBoundingClientRect(), e)], ...(erasing && { erase: true }) };
    show();
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    follow(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (pinch.current) {
      if (pointers.current.size < 2) return;
      const m = between();
      return zoomTo((pinch.current.zoom * m.dist) / pinch.current.dist, pinch.current.fx, pinch.current.fy, m.clientX, m.clientY);
    }
    if (drag.current) {
      scroller.current!.scrollLeft = drag.current.left - (e.clientX - drag.current.clientX);
      scroller.current!.scrollTop = drag.current.top - (e.clientY - drag.current.clientY);
      return;
    }
    if (!drawing.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    // A pen or a fast hand sends several points between two frames: all of them keep a quick curve round instead of a few straight cuts.
    const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const p of all.length > 0 ? all : [e]) drawing.current.points.push(at(r, p));
    show();
  }
  function up(e: PointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) pinched.current = false;
    drag.current = null;
    if (!drawing.current) return;
    strokes.current.push(drawing.current);
    undone.current = [];
    drawing.current = null;
    setCount(strokes.current.length);
  }
  const undo = (all: boolean) => {
    setPeek(false); // the eye goes once nothing is left, and a held key's release would then reach nothing
    if (all) undone.current = [];
    else if (strokes.current.length > 0) undone.current.push(strokes.current.at(-1)!);
    strokes.current = all ? [] : strokes.current.slice(0, -1);
    setCount(strokes.current.length);
  };
  const redo = () => {
    const back = undone.current.pop();
    if (!back) return;
    strokes.current.push(back);
    setCount(strokes.current.length);
  };
  // Keys work while the dialog is open (it is only mounted then); the radios keep their own arrow keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      // Space held lets a drag move the zoomed photo. With a control focused (the + just clicked, a brush size) it stays the control's, unless the mouse is over the photo:
      // then it is the drag's, and the control is not pressed by it.
      if (e.key === ' ') {
        if (t && (t.isContentEditable || t.matches('button, input, textarea, select, a')) && !over.current) return;
        e.preventDefault();
        return setSpaceHeld(true);
      }
      const action = painterKey(e, !!t && (t.isContentEditable || t.matches('textarea, input:not([type=radio])')));
      if (!action || busy || drawing.current) return;
      e.preventDefault();
      if (action === 'undo') undo(false);
      else if (action === 'redo') redo();
      else if (action === 'smaller' || action === 'larger') setBrush((b) => Math.min(BRUSHES.length - 1, Math.max(0, b + (action === 'larger' ? 1 : -1))));
      else if (action === 'zoomIn' || action === 'zoomOut' || action === 'fit') zoomBy(action === 'zoomIn' ? 1 : action === 'zoomOut' ? -1 : 0);
      else setErasing(action === 'erase');
    };
    const offSpace = (e: KeyboardEvent | FocusEvent) => {
      if (e.type !== 'blur' && (e as KeyboardEvent).key !== ' ') return;
      if (spaceHeld && e.type === 'keyup') e.preventDefault(); // a focused button would take the release as a press
      setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', offSpace);
    window.addEventListener('blur', offSpace);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', offSpace);
      window.removeEventListener('blur', offSpace);
    };
  });
  // Ctrl/Cmd + wheel over the photo changes the brush size, as in drawing apps, instead of zooming the page (React's onWheel is passive, so a native listener).
  // A trackpad sends many small deltas: they add up to one step per 50 px, a mouse notch (about 100 px) being one step.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !size) return;
    let sum = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (drawing.current) return; // as with the keys: a stroke keeps the width it started with, so the outline stays true to it
      sum += wheelPixels(e);
      if (Math.abs(sum) < 50) return;
      const larger = sum < 0;
      sum = 0;
      setBrush((b) => Math.min(BRUSHES.length - 1, Math.max(0, b + (larger ? 1 : -1))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [size]);
  const painted = count > 0 && strokes.current.some((s) => !s.erase);

  async function done() {
    if (!size || !painted) return;
    setBusy(true);
    setError('');
    try {
      const out = document.createElement('canvas');
      out.width = size.width;
      out.height = size.height;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, out.width, out.height);
      paint(ctx, strokes.current, 1, '#ffffff', '#000000');
      // Erased strokes may have taken every painted pixel back: a blank mask would redraw nothing and still be billed.
      if (!hasWhite(ctx, out.width, out.height)) return setError('Vùng tô đã bị tẩy hết. Hãy tô lại chỗ cần sửa.');
      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
      if (!blob) return setError('Không tạo được vùng tô từ ảnh này. Hãy thử ảnh nhỏ hơn.');
      const [mask] = await uploadImages([new File([blob], 'vung-can-sua.png', { type: 'image/png' })]);
      if (live.current) onDone(mask!, photo.id); // not once the dialog is closed
    } catch (e) {
      setError(uploadError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 id={headId}>Tô vùng cần sửa</h2>
      <p id={helpId} className="modal-sub">
        Tô lên chỗ cần vẽ lại bằng chuột, ngón tay hoặc bút. Chỉ phần đã tô được vẽ lại, phần còn lại của ảnh giữ nguyên. Chỗ nhỏ thì phóng to bằng nút + ở góc ảnh hoặc chụm hai ngón, rồi kéo ảnh bằng hai ngón. Việc tô cần chuột, màn hình cảm ứng hoặc bút; bạn dùng bàn phím vẫn bấm được các nút bên dưới.
      </p>
      <div ref={stage} className={styles.stage} data-peek={peek || undefined} data-erase={erasing || undefined} data-pan={spaceHeld || undefined} style={size ? { width: `min(100%, calc(60vh * ${size.width / size.height}))`, aspectRatio: `${size.width} / ${size.height}` } : undefined}>
        {/* Zoomed, the view grows past the stage and the scroller moves it: a wheel or trackpad scrolls it, a Space drag or two fingers move it. Zoomed, it also takes the
            keyboard's focus, so the arrow keys scroll it (a scrolling area nothing in which can be focused cannot be scrolled from the keyboard). */}
        <div ref={scroller} className={styles.scroller} {...(zoom > 1 && { tabIndex: 0, role: 'group', 'aria-label': 'Ảnh đang phóng to, dùng phím mũi tên để xem chỗ khác' })}>
          <div ref={view} className={styles.view}>
            <img src={photo.url ?? `/api/assets/${photo.id}/content`} alt="" draggable={false} onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
            {size && (
              <canvas ref={canvas} role="img" aria-label="Ảnh cần sửa, tô lên vùng cần sửa" aria-describedby={helpId} width={Math.round(size.width * scale)} height={Math.round(size.height * scale)} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerEnter={(e) => void (over.current = e.pointerType !== 'touch')} onPointerLeave={() => { over.current = false; if (ring.current) ring.current.hidden = true; }} />
            )}
          </div>
        </div>
        <div ref={ring} className={styles.ring} hidden aria-hidden="true" />
        {size && (
          <div className={styles.zoom}>
            <button type="button" aria-label="Thu nhỏ ảnh" title="Thu nhỏ ảnh" disabled={zoom <= 1 || busy} onClick={() => zoomBy(-1)}>
              <Icon name="minus" size={18} />
            </button>
            <button type="button" aria-label="Phóng to ảnh" title="Phóng to ảnh" disabled={zoom >= MAX_ZOOM || busy} onClick={() => zoomBy(1)}>
              <Icon name="plus" size={18} />
            </button>
          </div>
        )}
        {/* Held, the highlight steps aside to show the photo under it; let go, it comes back. Space or Enter does the same from the keyboard. */}
        {count > 0 && (
          <button type="button" className={styles.peek} aria-label="Giữ để xem ảnh gốc" title="Giữ để xem ảnh gốc" aria-pressed={peek}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setPeek(true); }} onPointerUp={() => setPeek(false)} onPointerCancel={() => setPeek(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && (e.preventDefault(), setPeek(true))} onKeyUp={() => setPeek(false)} onBlur={() => setPeek(false)} onContextMenu={(e) => e.preventDefault()}>
            <Icon name="eye" size={18} />
          </button>
        )}
      </div>
      {failed && (
        <p className="error" role="alert">
          Không mở được ảnh này.
        </p>
      )}
      <div className={styles.tools}>
        <span id={toolLabel} className="field-label">
          Công cụ
        </span>
        <div className={`segmented theme-choice ${styles.brushes}`} role="radiogroup" aria-labelledby={toolLabel}>
          {(['Tô', 'Tẩy'] as const).map((label, i) => (
            <label key={label}>
              <input type="radio" name={toolName} checked={erasing === (i === 1)} onChange={() => setErasing(i === 1)} />
              {label}
            </label>
          ))}
        </div>
        <span id={sizeLabel} className="field-label">
          Cỡ cọ
        </span>
        <div className={`segmented theme-choice ${styles.brushes}`} role="radiogroup" aria-labelledby={sizeLabel}>
          {BRUSHES.map(([label], i) => (
            <label key={label}>
              <input type="radio" name={sizeName} checked={brush === i} onChange={() => setBrush(i)} />
              {label}
            </label>
          ))}
        </div>
        <button type="button" disabled={count === 0 || busy} onClick={() => undo(false)}>
          Xoá nét cuối
        </button>
        <button type="button" disabled={count === 0 || busy} onClick={() => undo(true)}>
          Xoá hết
        </button>
        <button type="button" className={`primary ${styles.done}`} disabled={!painted || !size || busy} onClick={() => void done()}>
          {busy ? 'Đang lưu…' : 'Xong'}
        </button>
      </div>
      {/* Kept in the layout once painted: the dialog is centred, so a line that went away would move the photo under the hand after the first stroke. */}
      {size && (
        <p className="help" role="status" style={painted ? { visibility: 'hidden' } : undefined}>
          Chưa tô gì: tô lên ảnh trước khi bấm Xong.
        </p>
      )}
      <p className={`help ${styles.keys}`}>Phím tắt: B tô, E tẩy, [ và ] (hoặc Ctrl + lăn chuột) đổi cỡ cọ, + và − phóng to thu nhỏ, 0 xem cả ảnh, giữ Space rồi kéo để di chuyển ảnh, Ctrl+Z xoá nét cuối, Ctrl+Shift+Z làm lại.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * The area fix's mask slot: while the photo slot before it is empty it waits; with a photo its tile opens the painter, and the painted mask shows as a thumbnail with a remove button.
 * The page empties it when the member changes the photo (lib/apps.ts clearMaskAfter); a refill sets both slots and keeps it.
 */
export function MaskSlot({ label, empty, photo, mask, busy, onMask }: { label: string; empty: string; photo: Img | undefined; mask: Img | undefined; busy: boolean; onMask: (img: Img | null) => void }) {
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const labelId = useId();
  // What a finished upload is checked against: the dialog it was painted in must still be open, on the photo it was painted on.
  const now = useRef({ open, photo: photo?.id });
  now.current = { open, photo: photo?.id };
  const ready = hydrated && !!photo && !busy;
  return (
    <div className="field">
      <span id={labelId} className="field-label">
        {label}
      </span>
      <div className="slot" role="group" aria-labelledby={labelId} data-one={mask ? true : undefined}>
        {mask && (
          <ul className="slot-thumbs" aria-label={`${label}: vùng đã tô`}>
            <li>
              <img src={thumbUrl(mask.id)} alt="Vùng đã tô, màu trắng" />
              <span className="slot-chip" aria-hidden="true">
                {label}
              </span>
              <button type="button" aria-label="Bỏ vùng đã tô" disabled={busy} onClick={() => onMask(null)}>
                <Icon name="x" size={12} />
              </button>
            </li>
          </ul>
        )}
        {/* A painted mask fills the slot, as a photo does; to paint it again, remove it. */}
        {!mask && (
          <button type="button" className="slot-add" aria-haspopup="dialog" disabled={!ready} onClick={() => setOpen(true)}>
            <span className="slot-icon" aria-hidden="true">
              <Icon name="edit" size={16} />
            </span>
            <span className="slot-hint">{photo ? 'Tô vùng cần sửa' : empty}</span>
            <span className="slot-name" aria-hidden="true">
              {label}
            </span>
          </button>
        )}
      </div>
      {photo && (
        <Modal open={open} onClose={() => setOpen(false)} label="Tô vùng cần sửa">
          <Painter
            key={photo.id}
            photo={photo}
            onDone={(img, paintedOn) => {
              if (!maskLands(now.current.open, paintedOn, now.current.photo)) return;
              onMask(img);
              setOpen(false);
            }}
          />
        </Modal>
      )}
    </div>
  );
}
