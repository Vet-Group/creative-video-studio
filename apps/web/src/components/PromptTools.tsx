'use client';
// The prompt's tools: AI suggestions (three options from the worker), the member's recent words on this page, and a tall editor bound to the same
// text, with an undo for the last pick. In the prompt composer they sit in the box's toolbar; in the Image Generation bar (`compact`) they are
// round icons beside the text, so the bar's foot keeps one row. Only one list is open at a time; Escape or a click outside closes it.
// Translate shows a Vietnamese reading of English text for the staff to read; the prompt itself stays English (the models read it best).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { ParamFormat } from '@/lib/marketing';
import { runKey } from '@/lib/run-guard';
import { Icon } from './Icon';
import { useJobs } from './jobs';
import { Modal } from './Modal';
import s from './PromptComposer.module.css';
import { type Ask, BusyNote, isVietnamese, useSuggest, useTranslate } from './Suggestions';

export type PromptPart = 'ai' | 'recent' | 'translate' | 'clear' | 'expand';

interface Props {
  feature: string;
  format?: ParamFormat;
  value: string;
  onChange: (text: string) => void;
  maxLength?: number;
  /** Presses Run; false, or why as text, when Run is off (the editor then stays open and shows the why, which its modal hides on the page). */
  onRun: () => boolean | string | void;
  /** The AI request for this field; without it there is no AI button. Null keeps the button off until the page knows its model, so a request never goes without the model's room. */
  ask?: (() => Ask) | null;
  /** The AI button's name, e.g. the lines' own one on Advanced. */
  aiLabel?: string;
  parts?: readonly PromptPart[];
  /** Round icons for the Image Generation bar instead of the toolbar's labelled buttons. */
  compact?: boolean;
  /** The Translate button's name where a page has two (the prompt preview's), so each is told apart. */
  translateLabel?: string;
}

/** The three directions the options take, in the order the worker writes them (core/suggest.ts DIRECTIONS); the first is named for a plain take when the box was empty. */
const DIRECTION_LABELS = ['Sát ý bạn', 'Sáng tạo', 'Nổi bật'];

export function PromptTools({ feature, format, value, onChange, maxLength, onRun, ask, aiLabel = 'Gợi ý AI', parts = ['ai', 'recent', 'translate', 'clear', 'expand'], compact, translateLabel }: Props) {
  const { jobs } = useJobs();
  const ai = useSuggest();
  const tr = useTranslate(value.trim());
  const [prompts, setPrompts] = useState<string[] | null>(null); // null until the first answer: the Recent button is held in its place, so its arrival does not wrap the toolbar
  const [open, setOpen] = useState<'ai' | 'recent' | 'vi' | null>(null);
  // A reading is of the words it was asked for: new words close it.
  useEffect(() => setOpen((o) => (o === 'vi' ? null : o)), [value]);
  const [editing, setEditing] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null); // why the editor's Ctrl+Enter did not run
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const translateBtn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // An open list low in the form's scroll box would sit under Run: bring it into view, without moving the page when it already shows.
  useEffect(() => void (open && list.current?.scrollIntoView({ block: 'nearest' })), [open, ai.options.length, tr.vi]);
  const has = (p: PromptPart) => parts.includes(p);

  const load = useCallback(
    () => void api<{ prompts: string[] }>(`/api/recent-prompts?feature=${feature}${format ? `&format=${format}` : ''}`).then((r) => setPrompts(r.prompts), () => setPrompts((p) => p ?? [])),
    [feature, format],
  );
  // Again whenever a new job shows in the tray, so the words of a Run just sent are there.
  const newest = jobs[0]?.id;
  const wantsRecent = parts.includes('recent');
  useEffect(() => void (wantsRecent && load()), [load, newest, wantsRecent]);

  // Escape gives the focus back to the button that opened the list; a pick puts it in the prompt box beside the tools.
  const close = useCallback(() => {
    root.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
    setOpen(null);
  }, []);
  useEffect(() => {
    if (!open) return;
    // A click, not a press, so a touch that scrolls the form keeps the list; a press on a scroll bar (past the element's client box) only
    // scrolls too. The reading stays until Translate, Escape or new words: the member reads it while working on the form (owner, 2026-11-03).
    const onBar = (e: MouseEvent) => e.target instanceof Element && e.target.clientWidth > 0 && (e.offsetX >= e.target.clientWidth || e.offsetY >= e.target.clientHeight);
    // The path, not contains(): by the time a click reaches the document, React may have removed its button (Suggest again while busy).
    const away = (e: MouseEvent) => open !== 'vi' && !onBar(e) && root.current && !e.composedPath().includes(root.current) && setOpen(null);
    // On the document too: Safari does not focus a clicked button, so the key may not pass through the tools.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('click', away);
    document.addEventListener('keydown', esc);
    return () => (document.removeEventListener('click', away), document.removeEventListener('keydown', esc));
  }, [open, close]);

  const pick = (text: string) => {
    if (text !== value) setUndo({ before: value, after: text });
    onChange(text);
    setOpen(null);
    root.current?.closest('.prompt-box')?.querySelector('textarea')?.focus();
  };
  const suggest = () => ask && void ai.run(ask());
  const toggleAi = () => {
    if (open === 'ai') return setOpen(null);
    setOpen('ai');
    if (!ai.busy && ai.options.length === 0) suggest();
  };
  const btn = compact ? 'icon-button' : s.tool;
  const iconSize = compact ? 14 : 12; // alone in a button, or beside 12 px text
  const aiName = ai.busy ? 'Đang viết gợi ý…' : aiLabel;

  return (
    <span ref={root} className={compact ? `prompt-tools ${s.compact}` : s.tools} onKeyDown={(e) => e.key === 'Escape' && open && (e.stopPropagation(), close())}>
      {has('ai') && ask !== undefined && (
        <button type="button" className={`${btn} ${s.ai}`} disabled={!ask} aria-expanded={open === 'ai'} aria-label={compact ? aiName : undefined} title={compact ? aiName : undefined} onClick={toggleAi}>
          <Icon name="wand" size={iconSize} />
          {!compact && aiName}
        </button>
      )}
      {has('recent') && (!prompts || prompts.length > 0) && (
        <button type="button" className={btn} style={prompts ? undefined : { visibility: 'hidden' }} disabled={!prompts} aria-expanded={open === 'recent'} aria-label="Mô tả gần đây" title={compact ? 'Mô tả gần đây' : undefined} onClick={() => (open === 'recent' ? setOpen(null) : (load(), setOpen('recent')))}>
          <Icon name="clock" size={iconSize} />
          {!compact && <span aria-hidden="true">Gần đây</span>}
        </button>
      )}
      {undo && value === undo.after && (
        <button type="button" className={btn} aria-label={compact ? 'Hoàn tác' : undefined} title={compact ? 'Hoàn tác' : undefined} onClick={() => (onChange(undo.before), setUndo(null))}>
          <Icon name="left" size={iconSize} />
          {!compact && 'Hoàn tác'}
        </button>
      )}
      {/* Only for words that are not Vietnamese already; not in the Image Generation bar, whose 2x2 icons would grow a third row. */}
      {has('translate') && !compact && value.trim() && !isVietnamese(value) && (
        <button ref={translateBtn} type="button" className={btn} aria-label={translateLabel} aria-expanded={open === 'vi'} onClick={() => (open === 'vi' ? setOpen(null) : (setOpen('vi'), tr.translate()))}>
          <Icon name="translate" size={12} />
          Dịch
        </button>
      )}
      {!compact && <span className={s.spacer} />}
      {/* Clear and the editor wrap together, so a full toolbar never leaves one icon alone on a row. */}
      <span className={s.end}>
        {/* Clear sits right, beside the editor; not in the Image Generation bar, whose 2x2 icons would grow a third row. */}
        {has('clear') && !compact && value && (
          <button type="button" className={`${btn} ${s.iconTool}`} aria-label="Xoá mô tả" title="Xoá mô tả" onClick={() => pick('')}>
            <Icon name="x" size={14} />
          </button>
        )}
        {has('expand') && (
          <button type="button" className={compact ? btn : `${s.tool} ${s.iconTool}`} aria-label="Mở rộng" title="Mở rộng" onClick={() => setEditing(true)}>
            <Icon name="expand" size={14} />
          </button>
        )}
      </span>

      {open === 'ai' && (
        <div ref={list} className={s.popover} role="group" aria-label={aiLabel} aria-busy={ai.busy}>
          <div className={s.popHead}>
            {ai.busy ? <BusyNote text="AI đang viết 3 gợi ý…" /> : <span>Chọn một gợi ý</span>}
            {!ai.busy && (
              <button type="button" className={s.popAction} disabled={!ask} onClick={suggest}>
                <Icon name="wand" size={12} />
                Gợi ý khác
              </button>
            )}
          </div>
          {ai.busy && [0, 1, 2].map((i) => <span key={i} className={`skeleton ${s.skeletonBox}`} />)}
          {/* Numbered to compare, with its direction and length; the Vietnamese summary first to read fast, the English the field takes under it (owner, 2026-11-03). */}
          {ai.options.map((o, i) => {
            const vi = ai.meanings[i];
            return (
              <button key={o} type="button" className={s.option} onClick={() => pick(o)}>
                <span className={s.optionLabel}>
                  Gợi ý {i + 1} · {i === 0 && !value.trim() ? 'Cơ bản' : DIRECTION_LABELS[i]} · {o.length.toLocaleString('vi-VN')} ký tự
                </span>
                {vi && vi !== o ? (
                  <>
                    <span className={s.optionVi}>{vi}</span>
                    <span className={s.optionEn} lang="en">
                      {o}
                    </span>
                  </>
                ) : (
                  <span>{o}</span>
                )}
              </button>
            );
          })}
          {ai.error && (
            <p className={s.error} role="alert">
              {ai.error}
            </p>
          )}
        </div>
      )}
      {open === 'vi' && (
        <div ref={list} className={s.popover} role="group" aria-label="Bản dịch tiếng Việt" aria-busy={tr.busy}>
          <div className={s.popHead}>
            <span>Bản dịch tiếng Việt</span>
            <button type="button" className={s.popAction} onClick={() => (setOpen(null), translateBtn.current?.focus())}>
              <Icon name="x" size={12} />
              Đóng<span className="sr-only"> bản dịch</span>
            </button>
          </div>
          <p className={s.popNote}>Chỉ để đọc. Prompt gửi đi vẫn là tiếng Anh.</p>
          {tr.busy && (
            <>
              <BusyNote text="Đang dịch sang tiếng Việt…" />
              <span className="busy-lines" aria-hidden="true">
                <span className="skeleton" />
                <span className="skeleton" />
                <span className="skeleton" />
              </span>
            </>
          )}
          {tr.vi && <p className={s.translation}>{tr.vi}</p>}
          {tr.error && (
            <p className={s.error} role="alert">
              {tr.error}{' '}
              <button type="button" className="link-button" onClick={tr.translate}>
                Thử lại
              </button>
            </p>
          )}
        </div>
      )}
      {open === 'recent' && (
        <div ref={list} className={s.popover} role="group" aria-label="Mô tả gần đây">
          <div className={s.popHead}>
            <span>Mô tả bạn đã dùng gần đây</span>
          </div>
          {prompts?.map((p) => (
            <button key={p} type="button" className={s.option} onClick={() => pick(p)}>
              {p}
            </button>
          ))}
        </div>
      )}

      <Modal open={editing} onClose={() => (setEditing(false), setBlocked(null))} label="Sửa mô tả" className="choice-dialog prompt-editor">
        <h2>Sửa mô tả</h2>
        <textarea
          aria-label="Mô tả mở rộng"
          value={value}
          maxLength={maxLength}
          onChange={(e) => (onChange(e.target.value), setBlocked(null))}
          onKeyDown={runKey(() => {
            const r = onRun();
            if (r === false || typeof r === 'string') setBlocked(r || null);
            else setEditing(false);
          })}
          autoFocus
        />
        {blocked && (
          <p className="help" role="status">
            {blocked}
          </p>
        )}
        <div className={s.editorFoot}>
          <span>
            <span className="help">
              {value.length}
              {maxLength !== undefined && `/${maxLength}`}
            </span>{' '}
            · Ctrl+Enter để chạy
          </span>
          <button type="button" className="primary" onClick={() => (setEditing(false), setBlocked(null))}>
            Xong
          </button>
        </div>
      </Modal>
    </span>
  );
}
