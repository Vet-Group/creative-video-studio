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

type Stroke = { width: number; points: [number, number][] };

/** The strokes in one colour, with their coordinates (the photo's pixels) scaled by `scale`. A tap is a dot. */
function paint(ctx: CanvasRenderingContext2D, strokes: Stroke[], scale: number, color: string): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { width, points } of strokes) {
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

/** Whether the slot's mask no longer fits its photo: the photo changed and the mask did not, so it was painted on the old one. A refill that brings a new photo and a new mask together keeps its mask. */
export const maskIsStale = (was: { photo?: string; mask?: string }, now: { photo?: string; mask?: string }): boolean => now.mask !== undefined && now.photo !== was.photo && now.mask === was.mask;

/** Whether a finished upload may still become the slot's mask: the dialog it was painted in is still open, on the photo it was painted on (the member may have closed it, or changed the photo, while it was sent). */
export const maskLands = (open: boolean, paintedOn: string, photoNow: string | undefined): boolean => open && paintedOn === photoNow;

/** The photo under a canvas the member paints on with the mouse, a finger or a pen, a size and the buttons to undo; "Xong" hands the finished mask, with the photo it was painted on, to `onDone`. */
function Painter({ photo, onDone }: { photo: Img; onDone: (mask: Img, paintedOn: string) => void }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [brush, setBrush] = useState(1);
  const [count, setCount] = useState(0); // strokes made, for the buttons and to redraw after an undo
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(true); // false once the dialog is closed or the photo changed (the painter is then unmounted)
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const headId = useId();
  const helpId = useId();
  const sizeName = useId();
  const sizeLabel = useId();
  const scale = size ? Math.min(1, SHOW_SIDE / Math.max(size.width, size.height)) : 1;

  /** Draws every stroke, the one in progress too, as a highlight on the canvas (which the page fades over the photo, so crossing strokes do not darken). */
  function show() {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !canvas.current) return;
    ctx.clearRect(0, 0, canvas.current.width, canvas.current.height);
    paint(ctx, drawing.current ? [...strokes.current, drawing.current] : strokes.current, scale, HIGHLIGHT);
  }
  // Setting a canvas's size clears it, so the strokes are drawn again once it has one and after every undo.
  useLayoutEffect(show, [size, count]);

  const at = (e: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * size!.width, ((e.clientY - r.top) / r.height) * size!.height];
  };
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (!size || busy || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = { width: BRUSHES[brush]![1] * Math.max(size.width, size.height), points: [at(e)] };
    show();
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    drawing.current.points.push(at(e));
    show();
  }
  function up() {
    if (!drawing.current) return;
    strokes.current.push(drawing.current);
    drawing.current = null;
    setCount(strokes.current.length);
  }
  const undo = (all: boolean) => {
    strokes.current = all ? [] : strokes.current.slice(0, -1);
    setCount(strokes.current.length);
  };

  async function done() {
    if (!size || strokes.current.length === 0) return;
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
      paint(ctx, strokes.current, 1, '#ffffff');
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
        Tô lên chỗ cần vẽ lại bằng chuột, ngón tay hoặc bút. Chỉ phần đã tô được vẽ lại, phần còn lại của ảnh giữ nguyên. Việc tô cần chuột, màn hình cảm ứng hoặc bút; bạn dùng bàn phím vẫn bấm được các nút bên dưới.
      </p>
      <div className={styles.stage} style={size ? { width: `min(100%, calc(60vh * ${size.width / size.height}))`, aspectRatio: `${size.width} / ${size.height}` } : undefined}>
        <img src={photo.url ?? `/api/assets/${photo.id}/content`} alt="" draggable={false} onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
        {size && (
          <canvas ref={canvas} role="img" aria-label="Ảnh cần sửa, tô lên vùng cần sửa" aria-describedby={helpId} width={Math.round(size.width * scale)} height={Math.round(size.height * scale)} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        )}
      </div>
      {failed && (
        <p className="error" role="alert">
          Không mở được ảnh này.
        </p>
      )}
      <div className={styles.tools}>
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
        <button type="button" className={`primary ${styles.done}`} disabled={count === 0 || !size || busy} onClick={() => void done()}>
          {busy ? 'Đang lưu…' : 'Xong'}
        </button>
      </div>
      {count === 0 && size && (
        <p className="help" role="status">
          Chưa tô gì: tô lên ảnh trước khi bấm Xong.
        </p>
      )}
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
 * Another photo (or none) in the first slot takes the mask away, as it was painted on the old one; a refill that brings both at once keeps it.
 */
export function MaskSlot({ label, empty, photo, mask, busy, onMask }: { label: string; empty: string; photo: Img | undefined; mask: Img | undefined; busy: boolean; onMask: (img: Img | null) => void }) {
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const was = useRef({ photo: photo?.id, mask: mask?.id });
  useEffect(() => {
    if (maskIsStale(was.current, { photo: photo?.id, mask: mask?.id })) onMask(null);
    was.current = { photo: photo?.id, mask: mask?.id };
  }, [photo?.id, mask?.id]);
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
