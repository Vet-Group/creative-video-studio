'use client';
// The storyboard video app (api/storyboards): the seller gives a product photo and an idea, the AI writes 3 to 5 scenes, the seller edits them and
// makes or redoes each scene's still (cheap), then the make-video button makes one clip per scene and the worker joins them into one video. Laid out like the other app pages
// (the form card beside History and About); the open board is in the address (?board=), so a reload or the History tab comes back to it and its polling resumes.
import { STORYBOARD_IDEA_MAX, STORYBOARD_MAX_SCENES, STORYBOARD_MIN_SCENES, STORYBOARD_PROMPT_MAX, STORYBOARD_SEAMLESS_SCENE_SEC, STORYBOARD_VI_MAX } from '@cvs/core/storyboard';
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError, api, errorText, type JobStatus, sendJson, thumbUrl } from '@/lib/api';
import type { AppConfig } from '@/lib/apps';
import type { FailureReason } from '@/lib/job-failure';
import { save as saveBlob } from '@/lib/compress-download';
import type { QcView } from '@/lib/qc';
import { confirmRun, usd } from '@/lib/run-guard';
import { NARROW, useMediaQuery } from '@/lib/use-media-query';
import { samplesPending, useSamples, versionedSample } from '@/lib/use-samples';
import { AppAbout, AppArt, AppHeader, TAB_LABEL } from './AppPage';
import { confirmDialog } from './Confirm';
import { copyError, copySamples, type Img, Slot, uploadError, uploadImages, WorkTabs } from './image-tools';
import { JobFailureNote } from './JobFailure';
import { ListSkeleton } from './ListSkeleton';
import { LoadError } from './LoadError';
import { ModelPicker } from './ModelPicker';
import { NoPeopleNote } from './NoPeopleNote';
import { QcFlag } from './QcFlag';
import s from './StoryboardApp.module.css';

type BoardTab = 'create' | 'history' | 'examples' | 'about';
const LABEL: Record<BoardTab, string> = { create: TAB_LABEL.create, history: TAB_LABEL.history, examples: TAB_LABEL.examples, about: TAB_LABEL.about };

/** The Examples tab's one fixed sample (owner, 2026-12-01): a joined video, its product photo and its idea, as uploaded samples (lib/samples.ts). The tab waits for the clip. */
export const STORYBOARD_EXAMPLE = {
  video: 'storyboard-video-example-1.mp4',
  poster: 'storyboard-video-example-1.jpg',
  product: 'storyboard-video-example-1-input.jpg',
  idea: 'Áo nỉ xanh rêu cho một ngày dạo phố mùa đông: ấm, mềm, dễ phối đồ, hợp đi cà phê cuối tuần.',
  aspect: '16:9',
  meta: 'Ngang 16:9 · 4 cảnh × 6 giây · Veo 3.1 Lite',
};
const ASPECTS = [
  { id: '9:16', label: 'Dọc 9:16' },
  { id: '1:1', label: 'Vuông 1:1' },
  { id: '16:9', label: 'Ngang 16:9' },
];

interface SceneJob {
  id: string;
  modelId: string;
  status: JobStatus;
  error: string | null;
  failureReason: FailureReason | null;
  resolution: string | null;
  modelResolution: string | null;
  unbilled: boolean;
  outputAssetId: string | null;
  gone: boolean;
  qc: QcView | null;
}
interface Scene {
  key: string;
  vi: string;
  image: string;
  motion: string;
  stale: boolean;
  /** A render or a retry is still sending this scene's clip (or a request its still): its retry waits. */
  submitting: boolean;
  /** Its first still is made once scene 1's still succeeded (images route). */
  waiting: boolean;
  redosLeft: number;
  imageJob: SceneJob | null;
  clipJob: SceneJob | null;
  /** What its stills (redos too) and clips have cost so far. */
  spentUsd: string;
}
type SceneText = Pick<Scene, 'vi' | 'image' | 'motion'> & { key?: string };
interface ClipModel {
  id: string;
  label: string;
  isMock: boolean;
  resolution: string | null;
  durationSec: number;
  estimateUsd: string;
  audio: boolean;
  noPeople: boolean;
}
export interface Board {
  id: string;
  idea: string;
  aspect: string;
  status: 'writing' | 'draft' | 'rendering' | 'joining' | 'succeeded' | 'failed';
  display: Board['status'] | 'partial';
  writingScene: string | null;
  rendered: boolean;
  rev: number;
  error: string | null;
  scenes: Scene[];
  modelId: string;
  models: ClipModel[];
  defaultModelId: string | null;
  clipUsd: string | null;
  totalUsd: string | null;
  /** The seamless video's price (one job of 3 s a scene), or null while its model is off. */
  seamlessUsd: string | null;
  /** The seamless video's job: running, done, or failed (the board back in draft). */
  seamlessJob: SceneJob | null;
  imageUsd: string | null;
  /** A still of scenes 2..N, sent with scene 1's still as a second image. */
  imageAnchoredUsd: string | null;
  /** What the board has cost so far: every still and clip it made and the AI's writes. */
  spentUsd: string;
  /** The writer's English line on who appears and the setting, sent with every still; shown read-only. */
  cast: string;
  imagesLeft: number;
  clipsToday: { used: number; cap: number };
  joinBlocker: string | null;
  outputAssetId: string | null;
  /** The board's maker is a system account: the Library lists its results only with `system=1`. */
  ownerSystem?: boolean;
}
interface BoardItem {
  id: string;
  idea: string;
  aspect: string;
  status: Board['status'];
  scenes: number;
  outputAssetId: string | null;
  /** Scene 1's still, the list's thumbnail. */
  stillAssetId: string | null;
  createdAt: string;
}

const RUNNING: JobStatus[] = ['queued', 'submitting', 'running'];
const failed = (j: SceneJob | null) => !!j && (['failed', 'failed_unknown', 'timed_out'].includes(j.status) || j.gone);
/** The scenes of a rendered board whose clip must be made again before the join. */
export const scenesToRetry = (b: Board): Scene[] => (b.display === 'partial' || (b.status === 'failed' && b.rendered) ? b.scenes.filter((x) => !x.submitting && (!x.clipJob || failed(x.clipJob))) : []);
/** The one model the retries start on: the one the first of these clips failed on, else the default one, else the cheapest with sound. A model that refused a person here is
 * left out with every other known to refuse them, and so is one less sharp than the clips it replaces, so no scene stands out as the blurry one in the joined video. */
export function retryModel(b: Board): ClipModel | undefined {
  const clips = scenesToRetry(b).flatMap((x) => x.clipJob ?? []);
  const refusedOn = new Set(clips.filter((c) => c.failureReason === 'real_person').map((c) => c.modelId));
  const px = (r?: string | null) => parseInt(r ?? '', 10) || 0;
  const least = Math.max(0, ...clips.map((c) => px(c.modelResolution)));
  const only = (models: ClipModel[], ok: (m: ClipModel) => boolean) => (models.some(ok) ? models.filter(ok) : models);
  const open = only(only(b.models, (m) => !refusedOn.size || !(m.noPeople || refusedOn.has(m.id))), (m) => px(m.resolution) >= least);
  const tried = clips.find((c) => !refusedOn.has(c.modelId))?.modelId ?? b.modelId;
  return open.find((m) => m.id === tried) ?? open.find((m) => m.id === b.defaultModelId) ?? open.find((m) => m.audio) ?? open[0];
}
/** Polling: every 4 s while the AI writes or a still is being made, sent or product-checked (at most 45 reads), every 10 s while the clips are made or joined (30 minutes), else none. */
export const pollPlan = (b: Board | null): { ms: number; tries: number } | null =>
  !b ? null
  : b.status === 'writing' || (b.status === 'draft' && b.scenes.some((x) => x.submitting || (x.imageJob && (RUNNING.includes(x.imageJob.status) || x.imageJob.qc?.status === 'pending')))) ? { ms: 4000, tries: 45 }
  : b.status === 'rendering' || b.status === 'joining' ? { ms: 10_000, tries: 180 }
  : null;

/**
 * Asks before the make-video button (or, with `seamless`, the seamless-video button) sends: once, naming the flagged stills with the price when the product check flagged
 * any (never blocking, owner decision), else the usual price confirm; the seamless video always asks (owner decision 2026-12-01).
 */
export function confirmVideo(b: Board, seamless = false): Promise<boolean> {
  const flagged = b.scenes.filter((x) => x.imageJob?.qc?.status === 'flagged').length;
  const price = usd((seamless ? b.seamlessUsd : b.totalUsd) ?? 0);
  const what = `${seamless ? 'video liền mạch' : 'video'} ${b.scenes.length} cảnh`;
  if (flagged > 0) {
    return confirmDialog({
      title: `${flagged} cảnh có thể đã bị đổi sản phẩm. Vẫn làm video?`,
      body: `Bạn có thể bấm Tạo lại ảnh ở cảnh đó để sửa trước. ${seamless ? 'Video liền mạch' : 'Video'} ${b.scenes.length} cảnh có giá ${price}.`,
      confirmLabel: 'Vẫn làm video',
    });
  }
  return seamless ? confirmDialog({ title: `Làm ${what} với giá ${price}?`, confirmLabel: 'Tiếp tục' }) : confirmRun(b.totalUsd, `Làm ${what} với giá ${price}?`);
}

/**
 * When the page asks for the waiting scenes' first stills: a draft whose scene 1 still succeeded, with a waiting scene that has no still yet. The answer is the board
 * and scene 1's job, asked for once (a refusal is not asked again until scene 1 is redone), or null when not due.
 */
export const restDue = (b: Board): string | null => {
  const first = b.scenes[0]?.imageJob;
  return b.status === 'draft' && first?.status === 'succeeded' && !first.gone && b.scenes.some((x) => x.waiting && !x.imageJob && !x.submitting) ? `${b.id}:${first.id}` : null;
};

/** A cap this high is an Admin's, in effect none: the cost line leaves it out. */
const UNLIMITED_CLIP_CAP = 10_000;

/** The day's clip use for the cost line: "dùng used/cap lượt hôm nay", without the cap when it is effectively unlimited. */
export const clipsTodayText = ({ used, cap }: Board['clipsToday']): string => `dùng ${used}${cap >= UNLIMITED_CLIP_CAP ? '' : `/${cap}`} lượt hôm nay`;

/** What a clip chip says. */
export const clipLabel = (j: SceneJob | null): string => (!j ? 'Chưa có clip' : failed(j) ? 'Lỗi' : j.status === 'succeeded' ? 'Xong' : j.status === 'running' ? 'Đang làm' : 'Đang chờ');

/** Why the make-video button (with `seamless`, the seamless-video button) is off, or null: every scene needs its still, the model a price, and the day's clip cap a slot per scene. */
export function renderReason(b: Board, seamless = false): string | null {
  if (b.scenes.some((x) => x.imageJob?.status !== 'succeeded' || x.imageJob.gone)) return 'Mọi cảnh cần có ảnh trước khi làm video.';
  if (seamless ? !b.seamlessUsd : !b.totalUsd) return seamless ? 'Video liền mạch đang tắt.' : 'Mô hình video đang tắt. Hãy chọn mô hình khác.';
  const left = b.clipsToday.cap - b.clipsToday.used;
  if (b.scenes.length > left) return `Không đủ lượt clip hôm nay: cần ${b.scenes.length}, còn ${Math.max(0, left)}.`;
  return null;
}

/**
 * The first stills a draft still needs: how many scenes have none and their price, each scene's still price, and whether scene 1's still holds the rest (`firstMaking`:
 * being made; `firstBroken`: failed or deleted with a redo left), as the rest take it as their second image (images route).
 */
export function missingStills(b: Board) {
  const first = b.scenes[0];
  const firstMaking = !!first && (first.submitting || (!!first.imageJob && RUNNING.includes(first.imageJob.status)));
  // With no redo left on a failed scene 1 the rest go without it, at the one-input price.
  const firstBroken = !!first && failed(first.imageJob) && first.redosLeft > 0;
  const anchorAhead = !first || !failed(first.imageJob);
  const imageUsdOf = (i: number) => (i > 0 && anchorAhead ? (b.imageAnchoredUsd ?? b.imageUsd) : b.imageUsd);
  const missing = b.scenes.filter((x) => !x.imageJob).length;
  const missingUsd = b.scenes.reduce((sum, x, i) => sum + (x.imageJob ? 0 : Number(imageUsdOf(i))), 0);
  return { missing, missingUsd, imageUsdOf, firstMaking, firstBroken };
}

/** The phone's run bar on a draft: its next paid step with the price, the missing stills while a scene has none, else the video (off with its reason). */
export function RunStep({ board: b, busy, onImages, onVideo }: { board: Board; busy: boolean; onImages: () => void; onVideo: () => void }) {
  const reasonId = useId();
  const { missing, missingUsd, firstMaking, firstBroken } = missingStills(b);
  if (missing > 0)
    return (
      <button type="button" className="primary run" disabled={busy || b.imagesLeft < missing || firstMaking || firstBroken} onClick={onImages}>
        Tạo ảnh {missing} cảnh{b.imageUsd && <span className="run-cost">· {usd(missingUsd)}</span>}
      </button>
    );
  const reason = renderReason(b);
  return (
    <>
      {reason && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
      <button type="button" className="primary run" disabled={busy || !!reason} aria-describedby={reason ? reasonId : undefined} onClick={onVideo}>
        Làm video{b.totalUsd && <span className="run-cost">· {usd(b.totalUsd)}</span>}
      </button>
    </>
  );
}

const SHEET_MAX_W = 1600;
const SHEET_MAX_CELL_H = 640;
const SHEET_GAP = 16;
const SHEET_LABEL = 48;

/** The contact sheet's grid for `n` stills of `aspect`: up to 5 tall, 3 square or 2 wide stills a row, at most SHEET_MAX_W px wide, a label band under each. */
export function sheetLayout(n: number, aspect: string) {
  const [w, h] = aspect === '16:9' ? [16, 9] : aspect === '1:1' ? [1, 1] : [9, 16];
  const cols = Math.max(1, Math.min(n, aspect === '16:9' ? 2 : aspect === '1:1' ? 3 : 5));
  const cellW = Math.min(Math.floor((SHEET_MAX_W - SHEET_GAP * (cols + 1)) / cols), Math.floor((SHEET_MAX_CELL_H * w) / h));
  const cellH = Math.round((cellW * h) / w);
  const rows = Math.ceil(n / cols);
  return { cols, cellW, cellH, width: cols * cellW + SHEET_GAP * (cols + 1), height: SHEET_GAP + rows * (cellH + SHEET_LABEL + SHEET_GAP) };
}

/** The stills shown on a board, in scene order with their scene number. */
const stillsOf = (b: Board) => b.scenes.flatMap((x, i) => (x.imageJob?.status === 'succeeded' && x.imageJob.outputAssetId && !x.imageJob.gone ? [{ n: i + 1, assetId: x.imageJob.outputAssetId }] : []));

/** Saves one JPEG of every still of the board in scene order, "Cảnh N" under each, drawn in the browser. */
async function downloadContactSheet(b: Board) {
  const shots = stillsOf(b);
  const bitmaps = await Promise.all(
    shots.map(async (x) => {
      const res = await fetch(`/api/assets/${x.assetId}/content`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return createImageBitmap(await res.blob());
    }),
  );
  const { cols, cellW, cellH, width, height } = sheetLayout(shots.length, b.aspect);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, width, height);
  g.fillStyle = '#111';
  g.font = '600 26px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  bitmaps.forEach((bm, k) => {
    const x = SHEET_GAP + (k % cols) * (cellW + SHEET_GAP);
    const y = SHEET_GAP + Math.floor(k / cols) * (cellH + SHEET_LABEL + SHEET_GAP);
    const scale = Math.max(cellW / bm.width, cellH / bm.height); // cover: a still of another shape is cropped to the cell
    g.drawImage(bm, (bm.width - cellW / scale) / 2, (bm.height - cellH / scale) / 2, cellW / scale, cellH / scale, x, y, cellW, cellH);
    g.fillText(`Cảnh ${shots[k]!.n}`, x + cellW / 2, y + cellH + SHEET_LABEL / 2);
    bm.close();
  });
  const blob = await new Promise<Blob>((done, fail) => canvas.toBlob((p) => (p ? done(p) : fail(new Error('no jpeg'))), 'image/jpeg', 0.9));
  canvas.width = canvas.height = 0;
  saveBlob(blob, `kich-ban-${b.id.slice(0, 8)}-cac-canh.jpg`);
}

/** A refusal's text: errorText, with the jobs route's hourly copy limit (English) put in Vietnamese. */
export function boardError(e: unknown, fallback: string): string {
  if (e instanceof ApiError && e.status === 429 && e.message.includes('new files an hour')) return 'Bạn đã tạo quá nhiều tệp trong một giờ. Hãy thử lại sau.';
  return errorText(e, fallback);
}

/** Sends one change to board `b` at its rev: the board it answers with, or null once another board was opened meanwhile (that answer must not replace it). */
export async function sendAction(b: Board, path: string, body: Record<string, unknown>, method: string, selected: () => string | null): Promise<Board | null> {
  const answer = await api<Board>(`/api/storyboards/${encodeURIComponent(b.id)}${path}`, sendJson(method, { rev: b.rev, ...body }));
  return selected() === b.id ? answer : null;
}

/** The board a poll read, unless the one shown is newer (an action answered while the read was on its way). */
export const fresher = (cur: Board | null, b: Board): Board => (cur && cur.id === b.id && b.rev < cur.rev ? cur : b);

const STATUS_TEXT: Record<Board['display'], string> = {
  writing: 'Đang viết',
  draft: 'Bản nháp',
  rendering: 'Đang làm video',
  partial: 'Cần thử lại cảnh',
  joining: 'Đang ghép',
  succeeded: 'Xong',
  failed: 'Lỗi',
};

/** The board's address, so a reload or a shared link comes back to it. */
const syncUrl = (slug: string, id: string | null) => window.history.replaceState(null, '', id ? `/apps/${slug}?board=${encodeURIComponent(id)}` : `/apps/${slug}`);

/** `initialBoard`: a board to open again (?board=). `isAdmin`: a failed job's raw error is shown to an Admin. */
export function StoryboardApp({ app, initialBoard, isAdmin = false }: { app: AppConfig; initialBoard?: string; isAdmin?: boolean }) {
  const narrow = useMediaQuery(NARROW);
  const have = useSamples();
  const [tab, setTab] = useState<BoardTab | null>(null);
  const [boardId, setBoardId] = useState<string | null>(initialBoard ?? null);
  const [board, setBoard] = useState<Board | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState<Img[]>([]);
  const [idea, setIdea] = useState('');
  const [aspect, setAspect] = useState('9:16');
  const [drafts, setDrafts] = useState<Record<string, Pick<Scene, 'vi' | 'image' | 'motion'>>>({});
  const latest = useRef<Board | null>(null);
  const selected = useRef<string | null>(boardId);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  /** The restDue key the waiting scenes' stills were last asked for at, so a refusal is not asked again by itself. */
  const asked = useRef('');
  const ideaId = useId();
  const aspectId = useId();
  const reasonId = useId();
  latest.current = board;
  selected.current = boardId;

  // A board just answered keeps the edits it does not hold yet (a box typed in while another scene was saved).
  const show = useCallback((b: Board) => {
    latest.current = b; // the next send of a row of them carries this rev before the page renders again
    setBoard(b);
    setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([key, t]) => b.scenes.some((x) => x.key === key && (x.vi !== t.vi || x.image !== t.image || x.motion !== t.motion)))));
  }, []);

  // Opens the board in the address, or the one just made or picked.
  useEffect(() => {
    syncUrl(app.slug, boardId);
    if (!boardId) return setBoard(null);
    let live = true;
    setLoadFailed(false);
    api<Board>(`/api/storyboards/${encodeURIComponent(boardId)}`).then(
      (b) => live && show(b),
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [boardId, reloads]);

  // Follows the board while something runs; paused while the tab is hidden, and given up after the plan's reads with a reload button.
  const plan = pollPlan(board);
  const planKey = plan ? `${plan.ms}` : '';
  useEffect(() => {
    if (!board || !plan) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setStalled(false);
    const tick = () => {
      if (!live || document.hidden) return; // a hidden tab waits for visibilitychange
      if (++tries > plan.tries) return setStalled(true);
      api<Board>(`/api/storyboards/${encodeURIComponent(board.id)}`).then(
        (b) => {
          if (!live) return;
          setBoard((cur) => fresher(cur, b));
          timer = setTimeout(tick, plan.ms);
        },
        () => live && (timer = setTimeout(tick, plan.ms)), // a dropped read tries again
      );
    };
    const onVisible = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      tick();
    };
    timer = setTimeout(tick, plan.ms);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [board?.id, planKey, reloads]);

  // The first stills make scene 1 alone and mark the rest waiting (images route); once its still succeeded they are asked for, with it as their second image, also
  // after a reload. A redo of scene 1 marks no scene, so it redoes no other one.
  useEffect(() => {
    const due = board && restDue(board);
    if (!due || busy || asked.current === due) return;
    asked.current = due;
    void act('/images');
  }, [board, busy]);

  /** Sends one change to the board and shows the board it answers with; a refusal shows its reason and reads the board again. */
  async function act(path: string, body: Record<string, unknown> = {}, method = 'POST'): Promise<boolean> {
    await saving.current; // an edit saved on blur goes first, so the action carries its rev
    const b = latest.current;
    if (!b) return false;
    setBusy(true);
    setError('');
    try {
      const answer = await sendAction(b, path, body, method, () => selected.current);
      if (answer) show(answer);
      return !!answer;
    } catch (e) {
      if (selected.current !== b.id) return false; // a refusal for a board no longer open
      setError(boardError(e, 'Không thực hiện được, hãy thử lại.'));
      setReloads((n) => n + 1);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Makes these scenes' clips again on `model`, one after another; the first refusal stops the row. */
  async function retryScenes(keys: string[], model?: ClipModel) {
    const total = model && (Number(model.estimateUsd) * keys.length).toFixed(4);
    if (total && !(await confirmRun(total, `Thử lại ${keys.length} cảnh với giá ${usd(total)}?`))) return;
    for (const key of keys) {
      if (!(await act(`/scenes/${encodeURIComponent(key)}/clip`, model ? { modelId: model.id, maxUsd: Number(model.estimateUsd) } : {}))) return;
    }
  }

  /** Saves the edited scenes (all of them, as the board keeps its order), or `scenes` when given. */
  function save(scenes?: SceneText[]) {
    const b = latest.current;
    if (!b) return;
    const next = scenes ?? b.scenes.map((x) => ({ key: x.key, ...(drafts[x.key] ?? { vi: x.vi, image: x.image, motion: x.motion }) }));
    saving.current = act('', { scenes: next }, 'PATCH');
  }

  async function add(files: File[]) {
    if (files.length === 0) return;
    setError('');
    setBusy(true);
    try {
      setPhoto(await uploadImages(files.slice(0, 1), 'image', '', 'product'));
    } catch (e) {
      setError(uploadError(e));
    } finally {
      setBusy(false);
    }
  }

  /** Fills the form from the example: its product photo copied as the member's own input, its idea and its frame. */
  async function pickExample() {
    setBoardId(null);
    if (narrow) setTab('create');
    setError('');
    setBusy(true);
    try {
      setPhoto(await copySamples([STORYBOARD_EXAMPLE.product], 'product'));
      setIdea(STORYBOARD_EXAMPLE.idea);
      setAspect(STORYBOARD_EXAMPLE.aspect);
    } catch (e) {
      setError(copyError(e, 'Không dùng được ví dụ này, hãy thử lại.'));
    } finally {
      setBusy(false);
    }
  }

  async function write() {
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/storyboards', sendJson('POST', { idea, productAssetId: photo[0]!.id, aspect }));
      setBoardId(id);
      if (narrow) setTab('create');
    } catch (e) {
      setError(boardError(e, 'Chưa viết được kịch bản, hãy thử lại.'));
    } finally {
      setBusy(false);
    }
  }

  async function makeVideo(b: Board, seamless = false) {
    if (!(await confirmVideo(b, seamless))) return;
    await act(seamless ? '/seamless' : '/render', { maxUsd: Number(seamless ? b.seamlessUsd : b.totalUsd) });
  }

  async function remove(item: BoardItem) {
    if (!(await confirmDialog({ title: 'Xoá kịch bản này?', body: 'Ảnh và clip của các cảnh vẫn còn trong Lịch sử chung.', confirmLabel: 'Xoá', danger: true }))) return false;
    await api(`/api/storyboards/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    if (item.id === boardId) setBoardId(null);
    return true;
  }

  // The tab shows from the start with a loading state in it, and goes only if the loaded list holds no clip.
  const example = have.has(STORYBOARD_EXAMPLE.video) || samplesPending();
  const tabs: BoardTab[] = [...(narrow ? (['create'] as const) : []), 'history', ...(example ? (['examples'] as const) : []), 'about'];
  const shown = shownTab(narrow, tab, example);
  const panel = shown === 'create' ? 'about' : shown;
  // On a phone a draft's next paid step takes the sticky run bar, and "Kịch bản mới" moves next to the state chip.
  const stepBar = narrow && !loadFailed && !!boardId && board?.id === boardId && board.status === 'draft';
  const writeReason = photo.length === 0 ? 'Thêm 1 ảnh sản phẩm.' : idea.trim() === '' ? 'Viết vài dòng ý tưởng cho video.' : null;

  return (
    <section aria-labelledby="app-title" className="create app-page">
      <h1 id="app-title" className="sr-only">
        {app.name}
      </h1>
      <div className="create-grid">
        <WorkTabs prefix="app" tabs={tabs} labels={LABEL} shown={shown} onSelect={setTab} />

        <div className="card form-card" id="app-panel-create" role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? 'app-tab-create' : undefined} hidden={narrow && shown !== 'create'}>
          <div className="form-scroll">
            <AppHeader app={app} />
            {!boardId ? (
              <>
                <Slot label="Sản phẩm" empty="Thêm 1 ảnh rõ nét của sản phẩm" inputLabel="Ảnh sản phẩm" images={photo} max={1} busy={busy} onAdd={(files) => void add(files)} onRemove={() => setPhoto([])} onPick={(a) => setPhoto([a])} slot="product" />
                <div className="field">
                  <label className="field-label" htmlFor={ideaId}>
                    Ý tưởng video
                  </label>
                  <textarea id={ideaId} rows={3} maxLength={STORYBOARD_IDEA_MAX} value={idea} placeholder="Ví dụ: áo hoodie ấm cho mùa đông, người mặc đi dạo phố tuyết rồi vào quán cà phê" onChange={(e) => setIdea(e.target.value)} />
                  <p className="help">AI viết 3–5 cảnh, mỗi cảnh khoảng 5 giây. Bạn sửa lại, xem ảnh từng cảnh rồi mới làm video.</p>
                </div>
                <div className="field">
                  <span className="field-label" id={aspectId}>
                    Khung hình
                  </span>
                  <div className="segmented theme-choice" role="radiogroup" aria-labelledby={aspectId}>
                    {ASPECTS.map((a) => (
                      <label key={a.id}>
                        <input type="radio" name={aspectId} value={a.id} checked={aspect === a.id} onChange={() => setAspect(a.id)} />
                        {a.label}
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : loadFailed ? (
              <LoadError text="Không tải được kịch bản này." onRetry={() => setReloads((n) => n + 1)} />
            ) : !board ? (
              <ListSkeleton text="Đang tải kịch bản…" />
            ) : (
              <BoardView key={board.id} board={board} drafts={drafts} setDrafts={setDrafts} busy={busy} isAdmin={isAdmin} onSave={save} onAct={(path, body, method) => void act(path, body, method)} onRetry={(keys, model) => void retryScenes(keys, model)} onVideo={() => void makeVideo(board)} onSeamless={() => void makeVideo(board, true)} onNew={stepBar ? () => setBoardId(null) : undefined} />
            )}
            {stalled && (
              <p className="help" role="status">
                Vẫn đang làm, quay lại sau.{' '}
                <button type="button" className="link-button" onClick={() => setReloads((n) => n + 1)}>
                  Tải lại
                </button>
              </p>
            )}
          </div>

          <div className="form-message">
            {!boardId && writeReason && (
              <p id={reasonId} className="help" role="status">
                {writeReason}
              </p>
            )}
            {stepBar && board?.models.find((m) => m.id === board.modelId)?.noPeople && <NoPeopleNote form="scenes" />}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="runbar">
            {stepBar && board ? (
              <RunStep board={board} busy={busy} onImages={() => void act('/images')} onVideo={() => void makeVideo(board)} />
            ) : boardId ? (
              <button type="button" className={s.again} disabled={busy} onClick={() => setBoardId(null)}>
                Kịch bản mới
              </button>
            ) : (
              <button type="button" className="primary run" disabled={!!writeReason || busy} aria-describedby={writeReason ? reasonId : undefined} onClick={() => void write()}>
                Viết kịch bản
                {busy && <span className="run-cost">· Đang gửi…</span>}
              </button>
            )}
          </div>
        </div>

        <div className="side" id={`app-panel-${panel}`} role="tabpanel" aria-labelledby={`app-tab-${panel}`} hidden={narrow && shown === 'create'}>
          {shown === 'history' ? (
            <BoardList
              app={app}
              openId={boardId}
              onOpen={(id) => (setBoardId(id), narrow && setTab('create'))}
              onRemove={remove}
              // On a phone the form is its own tab: open it first, then focus the idea once it has rendered.
              onStart={() => (narrow && setTab('create'), requestAnimationFrame(() => document.getElementById(ideaId)?.focus()))}
            />
          ) : shown === 'examples' ? (
            <StoryboardExamples busy={busy} onPick={() => void pickExample()} />
          ) : (
            <AppAbout app={app} />
          )}
        </div>
      </div>
    </section>
  );
}

/** The Examples tab: the example's video, its product photo and idea, and a button that fills the form from them once the photo sample is uploaded. */
export function StoryboardExamples({ busy, onPick }: { busy: boolean; onPick: () => void }) {
  const have = useSamples();
  const ex = STORYBOARD_EXAMPLE;
  if (!have.has(ex.video)) return <ListSkeleton text="Đang tải ví dụ…" />;
  return (
    <section aria-labelledby="storyboard-examples">
      <h2 id="storyboard-examples" className={s.listTitle}>
        Video ví dụ
      </h2>
      <div className={s.item}>
        <video src={versionedSample(`/api/samples/${ex.video}`)} poster={have.has(ex.poster) ? versionedSample(`/api/samples/${ex.poster}`) : undefined} controls playsInline preload="metadata" aria-label={`Video ví dụ: ${ex.idea}`} />
        <div className={s.example}>
          {have.has(ex.product) && <img src={versionedSample(`/api/samples/${ex.product}`)} alt="Ảnh sản phẩm của ví dụ" width={48} height={48} />}
          <p className={s.itemIdea}>{ex.idea}</p>
        </div>
        <p className="muted">{ex.meta}</p>
        {have.has(ex.product) && (
          <div className={s.actions}>
            <button type="button" disabled={busy} onClick={onPick}>
              Dùng ví dụ này
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** One open board: its state, the scene cards and the actions the state allows. */
export function BoardView({
  board: b, drafts, setDrafts, busy, isAdmin, onSave, onAct, onRetry, onVideo, onSeamless, onNew,
}: {
  board: Board;
  drafts: Record<string, Pick<Scene, 'vi' | 'image' | 'motion'>>;
  setDrafts: (f: (d: Record<string, Pick<Scene, 'vi' | 'image' | 'motion'>>) => Record<string, Pick<Scene, 'vi' | 'image' | 'motion'>>) => void;
  busy: boolean;
  isAdmin: boolean;
  onSave: (scenes?: SceneText[]) => void;
  onAct: (path: string, body?: Record<string, unknown>, method?: string) => void;
  onRetry: (keys: string[], model?: ClipModel) => void;
  onVideo: () => void;
  onSeamless: () => void;
  /** Leaves the board for a new one: on a phone's draft, whose run bar holds the next step (and the model's refusal note above it) instead. */
  onNew?: () => void;
}) {
  const reasonId = useId();
  const [sheet, setSheet] = useState<'' | 'busy' | 'failed'>('');
  const draft = b.status === 'draft';
  const n = b.scenes.length;
  const { missing, missingUsd, imageUsdOf, firstMaking, firstBroken } = missingStills(b);
  const reason = draft ? renderReason(b) : null;
  const seamlessReasonId = useId();
  const seamlessWhy = draft ? renderReason(b, true) : null;
  const texts = b.scenes.map((x) => ({ key: x.key, vi: x.vi, image: x.image, motion: x.motion }));
  const clip = b.models.find((m) => m.id === b.modelId);
  const library = libraryLink(b);
  const [picked, setPicked] = useState('');
  const toRetry = scenesToRetry(b);
  const retryOn = b.models.find((m) => m.id === picked) ?? retryModel(b);
  const pickable = b.models.map((m) => ({ id: m.id, label: m.label, isMock: m.isMock, supported: true, estimateUsd: m.estimateUsd, resolution: m.resolution, durationsSec: [m.durationSec], audio: m.audio }));

  if (b.status === 'writing' && !b.writingScene) {
    return (
      <div className={s.board}>
        <p className="help" role="status" aria-live="polite">
          AI đang viết kịch bản…
        </p>
        <ul className={s.scenes} aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className={`${s.scene} ${s.skeleton} skeleton`} />
          ))}
        </ul>
      </div>
    );
  }
  if (b.status === 'failed' && !b.rendered) {
    return (
      <div className={s.board}>
        <p className="error" role="alert">
          AI chưa viết được kịch bản này.
        </p>
        <button type="button" className={`primary ${s.tap}`} disabled={busy} onClick={() => onAct('/rewrite')}>
          Viết lại
        </button>
      </div>
    );
  }

  return (
    <div className={s.board}>
      <p className={s.idea}>
        <span className={s.state} data-state={b.display} role="status" aria-live="polite">
          {STATUS_TEXT[b.display]}
        </span>{' '}
        {onNew && (
          <button type="button" className={`link-button ${s.newLink}`} disabled={busy} onClick={onNew}>
            Kịch bản mới
          </button>
        )}{' '}
        {b.idea}
      </p>
      {Number(b.spentUsd) > 0 && <p className={s.cost}>Đã tốn {usd(b.spentUsd)} cho kịch bản này, gồm ảnh, clip và AI viết kịch bản.</p>}
      {b.status === 'writing' && (
        <p className="help" role="status" aria-live="polite">
          AI đang viết lại một cảnh…
        </p>
      )}
      <ol className={s.scenes}>
        {b.scenes.map((x, i) => {
          const d = drafts[x.key] ?? { vi: x.vi, image: x.image, motion: x.motion };
          const edit = (field: 'vi' | 'image' | 'motion', value: string) => setDrafts((all) => ({ ...all, [x.key]: { ...d, [field]: value } }));
          const blur = () => drafts[x.key] && (drafts[x.key]!.vi !== x.vi || drafts[x.key]!.image !== x.image || drafts[x.key]!.motion !== x.motion) && d.vi.trim() && d.image.trim() && d.motion.trim() && onSave();
          const imageRunning = !!x.imageJob && RUNNING.includes(x.imageJob.status);
          const rewriting = b.writingScene === x.key;
          return (
            <li key={x.key} className={s.scene} aria-busy={imageRunning || rewriting || undefined}>
              <div className={s.still} data-aspect={b.aspect}>
                {x.imageJob?.status === 'succeeded' && x.imageJob.outputAssetId && !x.imageJob.gone ? (
                  <img src={thumbUrl(x.imageJob.outputAssetId)} alt={`Ảnh cảnh ${i + 1}`} />
                ) : (
                  <span className={`${s.placeholder} ${imageRunning ? 'skeleton' : ''}`}>{imageRunning ? 'Đang tạo ảnh…' : failed(x.imageJob) ? 'Ảnh lỗi' : 'Chưa có ảnh'}</span>
                )}
              </div>
              <div className={s.body}>
                <h3>
                  Cảnh {i + 1}
                  {x.stale && <span className="tag">Cần cập nhật prompt</span>}
                  {b.rendered && !b.seamlessJob && (
                    <span className={s.chip} data-state={failed(x.clipJob) ? 'failed' : (x.clipJob?.status ?? 'none')}>
                      {clipLabel(x.clipJob)}
                    </span>
                  )}
                </h3>
                {Number(x.spentUsd) > 0 && <p className="muted">Đã tốn {usd(x.spentUsd)}</p>}
                {draft && !rewriting ? (
                  <>
                    <label className="sr-only" htmlFor={`${x.key}-vi`}>
                      Mô tả cảnh {i + 1}
                    </label>
                    <textarea id={`${x.key}-vi`} rows={2} maxLength={STORYBOARD_VI_MAX} value={d.vi} disabled={busy} onChange={(e) => edit('vi', e.target.value)} onBlur={blur} />
                    <details className={s.prompts}>
                      <summary>Prompt tiếng Anh</summary>
                      <label htmlFor={`${x.key}-image`}>Ảnh</label>
                      <textarea id={`${x.key}-image`} rows={3} maxLength={STORYBOARD_PROMPT_MAX} value={d.image} disabled={busy} onChange={(e) => edit('image', e.target.value)} onBlur={blur} />
                      <label htmlFor={`${x.key}-motion`}>Chuyển động</label>
                      <textarea id={`${x.key}-motion`} rows={3} maxLength={STORYBOARD_PROMPT_MAX} value={d.motion} disabled={busy} onChange={(e) => edit('motion', e.target.value)} onBlur={blur} />
                      {b.cast && (
                        <p className="help">
                          Nhân vật chung: <span lang="en">{b.cast}</span>
                        </p>
                      )}
                    </details>
                  </>
                ) : (
                  <p>{rewriting ? 'AI đang viết lại cảnh này…' : x.vi}</p>
                )}
                {x.imageJob && failed(x.imageJob) && !x.imageJob.gone && <JobFailureNote job={x.imageJob} isAdmin={isAdmin} />}
                <QcFlag qc={x.imageJob?.qc} />
                {b.rendered && failed(x.clipJob) && x.clipJob && !x.clipJob.gone && <JobFailureNote job={x.clipJob} isAdmin={isAdmin} />}
                <div className={s.actions}>
                  {draft && x.imageJob && (
                    <button type="button" disabled={busy || imageRunning || x.redosLeft === 0 || b.imagesLeft === 0 || (i > 0 && (firstMaking || firstBroken))} onClick={() => onAct('/images', { scene: x.key })}>
                      Tạo lại ảnh{imageUsdOf(i) && ` – ${usd(imageUsdOf(i)!)}`} (còn {x.redosLeft} lần)
                    </button>
                  )}
                  {draft && (
                    <button type="button" disabled={busy || rewriting} onClick={() => onAct('/rewrite', { scene: x.key })}>
                      AI viết lại cảnh
                    </button>
                  )}
                  {draft && (
                    <button type="button" disabled={busy || n <= STORYBOARD_MIN_SCENES} onClick={() => onSave(texts.filter((t) => t.key !== x.key))}>
                      Xoá cảnh
                    </button>
                  )}
                  {toRetry.includes(x) && (
                    <button type="button" disabled={busy} onClick={() => onRetry([x.key], retryOn)}>
                      Thử lại cảnh{retryOn && ` bằng ${retryOn.label} – ${usd(retryOn.estimateUsd)}`}
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div className={s.actions}>
        <button
          type="button"
          disabled={sheet === 'busy' || stillsOf(b).length === 0}
          onClick={() => (setSheet('busy'), downloadContactSheet(b).then(() => setSheet(''), () => setSheet('failed')))}
        >
          {sheet === 'busy' ? 'Đang ghép ảnh các cảnh…' : 'Tải ảnh ghép các cảnh'}
        </button>
      </div>
      {sheet === 'failed' && (
        <p className="error" role="alert">
          Không ghép được ảnh các cảnh. Hãy thử lại.
        </p>
      )}

      {draft && (
        <>
          <div className={s.actions}>
            <button type="button" disabled={busy || n >= STORYBOARD_MAX_SCENES || b.imagesLeft === 0} onClick={() => onSave([...texts, { vi: texts.at(-1)!.vi, image: texts.at(-1)!.image, motion: texts.at(-1)!.motion }])}>
              Thêm cảnh
            </button>
            {missing > 0 && (
              <button type="button" className="primary" disabled={busy || b.imagesLeft < missing || firstMaking || firstBroken} onClick={() => onAct('/images')}>
                Tạo ảnh {missing} cảnh{b.imageUsd && ` – ${usd(missingUsd)}`}
              </button>
            )}
          </div>
          {b.imagesLeft === 0 && <p className="help">Đã hết lượt tạo ảnh cho kịch bản này.</p>}
          {firstBroken && n > 1 && <p className="help">Ảnh cảnh 1 bị lỗi hoặc đã bị xoá: hãy tạo lại ảnh cảnh 1 trước, các cảnh sau sẽ theo ảnh đó.</p>}
          {(b.models.length > 1 || (b.models.length > 0 && !b.models.some((m) => m.id === b.modelId))) && <ModelPicker models={pickable} value={b.modelId} onChange={(id) => onAct('', { modelId: id }, 'PATCH')} />}
          {clip?.noPeople && !onNew && <NoPeopleNote form="scenes" />}
          <div className={s.render}>
            {b.totalUsd && clip && (
              <p className={s.cost}>
                {n} cảnh × {usd(b.clipUsd!)} = {usd(b.totalUsd)} · ghép miễn phí · {clipsTodayText(b.clipsToday)}
              </p>
            )}
            {clip && <p className="help">Mỗi clip {clip.durationSec} giây{clip.audio ? ', giữ âm thanh mô hình tạo' : ', không có âm thanh'}.</p>}
            {reason && (
              <p id={reasonId} className="help" role="status">
                {reason}
              </p>
            )}
            <button type="button" className="primary" disabled={busy || !!reason} aria-describedby={reason ? reasonId : undefined} onClick={onVideo}>
              Làm video
            </button>
            {b.seamlessUsd && (
              <>
                <p className="help">
                  Video liền mạch: AI làm cả {n} cảnh trong một video {STORYBOARD_SEAMLESS_SCENE_SEC * n} giây có âm thanh, không cần ghép · tính {n} lượt clip.
                </p>
                {seamlessWhy && seamlessWhy !== reason && (
                  <p id={seamlessReasonId} className="help" role="status">
                    {seamlessWhy}
                  </p>
                )}
                {b.seamlessJob && failed(b.seamlessJob) && (
                  <>
                    <p className="error" role="alert">
                      Lần làm video liền mạch trước bị lỗi.
                    </p>
                    {!b.seamlessJob.gone && <JobFailureNote job={b.seamlessJob} isAdmin={isAdmin} />}
                  </>
                )}
                <button type="button" disabled={busy || !!seamlessWhy} aria-describedby={seamlessWhy ? (seamlessWhy === reason ? reasonId : seamlessReasonId) : undefined} onClick={onSeamless}>
                  Làm video liền mạch – {usd(b.seamlessUsd)}
                </button>
              </>
            )}
          </div>
        </>
      )}

      {b.display === 'partial' && (
        <p className="help" role="status">
          Cần thử lại {b.scenes.filter((x) => !x.clipJob || failed(x.clipJob)).length} cảnh trước khi ghép video.
        </p>
      )}
      {toRetry.length > 0 && retryOn && (
        <div className={s.render}>
          <ModelPicker models={pickable} value={retryOn.id} onChange={setPicked} />
          {retryOn.noPeople && <NoPeopleNote form="scenes" />}
          {toRetry.length > 1 && (
            <button type="button" className="primary" disabled={busy || b.clipsToday.cap - b.clipsToday.used < toRetry.length} onClick={() => onRetry(toRetry.map((x) => x.key), retryOn)}>
              Thử lại cả {toRetry.length} cảnh – {usd(Number(retryOn.estimateUsd) * toRetry.length)}
            </button>
          )}
          <p className="help">Mỗi cảnh làm lại tính một lượt clip · {clipsTodayText(b.clipsToday)}</p>
        </div>
      )}
      {b.status === 'rendering' && b.seamlessJob && (
        <p className="help" role="status" aria-live="polite">
          Đang làm video liền mạch…
        </p>
      )}
      {b.status === 'joining' && (
        <p className="help" role="status" aria-live="polite">
          Đang ghép video…
        </p>
      )}
      {b.status === 'failed' && b.rendered && (
        <div className={s.render}>
          <p className="error" role="alert">
            Chưa ghép được video.
          </p>
          {b.joinBlocker && (
            <p id={reasonId} className="help">
              {b.joinBlocker}
            </p>
          )}
          <button type="button" className="primary" disabled={busy || !!b.joinBlocker} aria-describedby={b.joinBlocker ? reasonId : undefined} onClick={() => onAct('/join')}>
            Ghép lại
          </button>
        </div>
      )}
      {b.status === 'succeeded' && b.outputAssetId && (
        <div className={s.result}>
          <video src={`/api/assets/${b.outputAssetId}/content`} controls playsInline preload="metadata" aria-label="Video đã ghép" data-aspect={b.aspect} />
          <div className={s.actions}>
            <a className="link-button" href={`/api/assets/${b.outputAssetId}/download`}>
              Tải về
            </a>
            {library && (
              <Link className="link-button" href={library.href}>
                {library.label}
              </Link>
            )}
          </div>
          <p className="help">Clip làm lại từ Lịch sử không thay vào video ghép.</p>
        </div>
      )}
    </div>
  );
}

type BoardPage = { boards: BoardItem[]; next: string | null };

/** The tab on screen: the chosen one while it exists, Examples falling back once the loaded sample list holds no clip (the form on a phone, About otherwise). */
export const shownTab = (narrow: boolean, tab: BoardTab | null | undefined, example: boolean): BoardTab =>
  narrow ? (tab === 'examples' && !example ? 'create' : (tab ?? 'create')) : tab === 'history' || (tab === 'examples' && example) ? tab : 'about';

/** Where a finished board's video can be seen among the member's results: the seamless job, or scene 1's clip, opened in the Library (as a job's result toast does). */
export function libraryLink(b: Pick<Board, 'seamlessJob' | 'scenes' | 'ownerSystem'>): { href: string; label: string } | null {
  const id = b.seamlessJob?.id ?? b.scenes[0]?.clipJob?.id;
  if (!id) return null;
  return { href: `/library?${b.ownerSystem ? 'system=1&' : ''}item=${encodeURIComponent(id)}`, label: b.seamlessJob ? 'Xem trong Thư viện' : 'Xem các clip trong Thư viện' };
}

/** Whether the list read already shown needs no new read for the open board: it is loaded and holds that board, or none is open (a board just made is not in it yet). */
export const listCovers = (items: BoardItem[] | null, openId: string | null): boolean => !!items && (!openId || items.some((x) => x.id === openId));

/** The History tab: the member's boards, newest first, a page at a time (Xem thêm reads the next), each opened again on the form. `initial`: a first page already read. */
export function BoardList({
  app,
  openId,
  onOpen,
  onRemove,
  onStart,
  initial = null,
}: {
  app: AppConfig;
  openId: string | null;
  onOpen: (id: string) => void;
  onRemove: (item: BoardItem) => Promise<boolean>;
  onStart: () => void;
  initial?: BoardPage | null;
}) {
  const [items, setItems] = useState<BoardItem[] | null>(initial?.boards ?? null);
  const [next, setNext] = useState<string | null>(initial?.next ?? null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  /** The board whose delete failed, with the reason: shown in its own row. */
  const [removeError, setRemoveError] = useState<{ id: string; text: string } | null>(null);
  const loaded = useRef(items);
  loaded.current = items;
  useEffect(() => {
    if (listCovers(loaded.current, openId)) return; // opening a listed board changes nothing in the list
    let live = true;
    setFailed(false);
    api<BoardPage>('/api/storyboards').then(
      (r) => live && (setItems(r.boards), setNext(r.next)),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [tries, openId]);
  async function loadMore(before: string) {
    setMore(true);
    setError('');
    try {
      const r = await api<BoardPage>(`/api/storyboards?before=${encodeURIComponent(before)}`);
      setItems((list) => [...(list ?? []), ...r.boards.filter((b) => !list?.some((x) => x.id === b.id))]);
      setNext(r.next);
    } catch (e) {
      setError(boardError(e, 'Không tải thêm được. Hãy thử lại.'));
    } finally {
      setMore(false);
    }
  }
  if (failed && !items) return <LoadError text="Không tải được các kịch bản của bạn." onRetry={() => setTries((t) => t + 1)} />;
  if (!items) return <ListSkeleton text="Đang tải…" />;
  // The empty History of every app page (Shell's HistoryEmpty): the app's card art, what will appear here and a way to the form.
  if (items.length === 0)
    return (
      <div className="library-empty">
        <AppArt app={app} page />
        <p className="library-empty-title">Chưa có kịch bản nào.</p>
        <p className="muted">Mỗi kịch bản bạn viết sẽ hiện ở đây, kèm video sau khi ghép xong.</p>
        <p className="library-empty-actions">
          <button type="button" onClick={onStart}>
            Viết kịch bản đầu tiên
          </button>
        </p>
      </div>
    );
  return (
    <section aria-labelledby="storyboard-history">
      <h2 id="storyboard-history" className={s.listTitle}>
        Kịch bản của bạn
      </h2>
      <ul className={s.list}>
        {items.map((it) => (
          <li key={it.id} className={s.item} aria-current={it.id === openId || undefined}>
            {/* Scene 1's still, not a player: Mở opens the board with its video. */}
            {it.stillAssetId && (
              <div className={`${s.still} ${s.thumb}`} data-aspect={it.aspect}>
                <img src={thumbUrl(it.stillAssetId)} alt="" loading="lazy" />
              </div>
            )}
            <p className={s.itemIdea}>{it.idea}</p>
            <p className="muted">
              {STATUS_TEXT[it.status]} · {it.scenes} cảnh · {new Date(it.createdAt).toLocaleDateString('vi-VN')}
            </p>
            <div className={s.actions}>
              <button type="button" onClick={() => onOpen(it.id)}>
                Mở
              </button>
              {it.status === 'succeeded' && it.outputAssetId && (
                <a className="link-button" href={`/api/assets/${it.outputAssetId}/download`}>
                  Tải về
                </a>
              )}
              <button
                type="button"
                onClick={() => {
                  setRemoveError(null);
                  void onRemove(it).then(
                    (gone) => gone && setItems((list) => list?.filter((x) => x.id !== it.id) ?? null),
                    (e) => setRemoveError({ id: it.id, text: boardError(e, 'Không xoá được kịch bản này. Hãy thử lại.') }),
                  );
                }}
              >
                Xoá
              </button>
            </div>
            {removeError?.id === it.id && (
              <p className="error" role="alert">
                {removeError.text}
              </p>
            )}
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" className={s.tap} disabled={more} onClick={() => void loadMore(next)}>
          {more ? 'Đang tải…' : 'Xem thêm'}
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
