'use client';
// What the Try On and Image Generation pages share: the image-model picker data, the choice of model, ratio and resolution, the upload slot,
// the tab strip and the gallery of the company's outputs.
import { type CSSProperties, type ImgHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type RefObject, useEffect, useId, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { extraImagesUsd } from '@cvs/core/models';
import { api, ApiError, type Clip, sendJson, thumbUrl } from '@/lib/api';
import { asExample, dropRefillQuery, exampleFrom, lostInputs, nothingNote, nothingRefilled, refillFrom, reuseHref, type Skipped, skippedNote } from '@/lib/reuse';
import { NARROW, useMediaQuery, WIDE } from '@/lib/use-media-query';
import { numberedSamples } from '@/lib/examples';
import { isParamFormat } from '@/lib/marketing';
import type { BatchItem } from '@/lib/apps';
import { PRODUCT_TYPES } from '@/lib/product-types';
import { decodeOptimizerImage, optimizeImage } from '@/lib/media-optimizer';
import { useFashionModels } from '@/lib/use-fashion-models';
import { useHydrated } from '@/lib/use-hydrated';
import { checkPhoto } from '@/lib/photo-check';
import { reloadSamples, sampleThumb, samplesFailed, useSamples } from '@/lib/use-samples';
import { MAX_AUDIO_BYTES, MAX_BYTES, MAX_VIDEO_BYTES, MAX_VIDEO_BYTES_R2 } from '@/lib/upload-limits';
import type { RefVideo } from './ReferenceVideo';
import { AI_MODEL_SLOTS, slotOfLabel, UPLOAD_SLOTS, type UploadSlot } from '@/lib/upload-slots';
import { type FashionModelItem, usable } from '@/lib/fashion-models';
import { dropPhoto, dropRole, isPhotoDrag, type Photo, photoDrag, Recreate, useForm, useFreshResults, useJobs, useRecreated } from './jobs';
import { Icon, type IconName } from './Icon';
import { LoadError } from './LoadError';
import { Modal } from './Modal';
import { Preview } from './Preview';
import { Select } from './Select';
import { offersShelf, ShelfPicker } from './ShelfPicker';
import { StorePicker, type StoreOption } from './StorePicker';
import { SampleDetail } from './SampleDetail';
import type { ModelOption } from './ModelPicker';
import { fillBlanks } from './TemplateBlanks';

export interface ImageModel {
  id: string;
  label: string;
  provider: string;
  isMock: boolean;
  ratios: string[];
  resolutions: string[];
  /** USD per image by resolution, as 4-decimal strings. */
  prices: Record<string, string>;
  /** USD that each input image after the first adds to those prices. */
  extraImageUsd: number;
  maxImages: number;
  /** The model's prompt limit (the API caps it at PROMPT_CEILING). */
  maxPromptChars: number;
  /** It makes a picture from words alone (Image Generation with no reference image). */
  textToImage: boolean;
  /** The thinking levels it takes, the first the default (Nano Banana 2.1); empty for none. */
  thinking: string[];
  /** USD per image by level and resolution, as `prices` is at the first level; empty for none. */
  thinkingPrices: Record<string, Record<string, string>>;
  /** USD per image by quality and resolution, for the qualities that have their own price (GPT Image 2.5); empty for none. */
  qualityPrices: Record<string, Record<string, string>>;
  /** The recommendation score (0-100) for this feature, and whether it is the one to recommend. */
  score: number;
  recommended: boolean;
  /** Added in the last 14 days. */
  isNew: boolean;
  creditUsd: string | null;
  creditShown: boolean;
  /** How many marks the score rests on. */
  total: number;
  /** The usual run time in seconds (median and 75th percentile of recent runs, any member's); null with too few. */
  typicalSec?: { p50: number; p75: number } | null;
}
export interface Img {
  id: string;
  filename: string;
  /** A picture that is not an uploaded asset (an object URL, as in Media Optimizer); else the asset's content. */
  url?: string;
  /** A company example's photo, put on the form by an Examples tab use button (asExample in lib/reuse.ts). */
  example?: boolean;
}

/** What a company example's refill tells the member (Create adds that the store stays theirs). */
export const EXAMPLE_USED = 'Đã dùng ví dụ, kể cả ảnh. Hãy thay ảnh của ví dụ bằng ảnh của bạn.';

/** Under a photo field while it holds a company example's photos, to be swapped for the member's own: not always a product (a Try On model, a seamless motif). */
export function ExampleNote({ images }: { images: { example?: boolean }[] }) {
  return images.some((i) => i.example) ? (
    <p className="help" role="note">
      Đang dùng ảnh của ví dụ. Thay bằng ảnh của bạn.
    </p>
  ) : null;
}

/** Under a photo field: what looks wrong with its photos (too small, too dark), measured in the browser. A warning only: the Run stays the member's call.
 * The photos are checked one at a time and the text changes once, when all are done, so a screen reader reads it once per change of photos, not once per photo.
 * Nothing is rendered without a warning: an empty element would add a gap in the slot's column. */
export function PhotoCheck({ images }: { images: Img[] }) {
  const [text, setText] = useState('');
  // Keyed on the photos, not the array: some pages pass a new array on every render, and a photo whose check failed would be fetched again each time.
  const photos = JSON.stringify(images.map((i) => [i.id, i.url, i.filename, i.example]));
  useEffect(() => {
    let live = true;
    void (async () => {
      const lines: string[] = [];
      for (const i of images) {
        const warnings = i.example ? [] : await checkPhoto(i);
        if (!live) return; // the photos changed: a newer pass owns the text
        if (warnings.length > 0) lines.push(`${images.length > 1 ? i.filename : 'Lưu ý'}: ${warnings.join('; ')}.`);
      }
      setText(lines.join(' '));
    })();
    return () => {
      live = false;
    };
  }, [photos]); // `images` changes exactly when `photos` does
  return text ? (
    <p className="help" role="status">
      {text}
    </p>
  ) : null;
}

export const RATIO_LABEL: Record<string, string> = { auto: 'Tự động' };
/** Fash's Minimal, Medium and High. */
export const THINKING_LABEL: Record<string, string> = { minimal: 'Tối thiểu', medium: 'Vừa', high: 'Cao' };
export const UPLOAD_ERROR = 'Không tải ảnh lên được do lỗi mạng hoặc máy chủ. Hãy thử lại.';
/** The 429 of POST /api/assets/samples: the hourly cap on new pictures. */
export const COPY_LIMIT_ERROR = 'Bạn đã thêm quá nhiều ảnh trong một giờ. Hãy thử lại sau.';
/** The text for a failed sample copy: the hourly cap has its own, anything else is `text`. */
export const copyError = (e: unknown, text: string) => (e instanceof ApiError && e.status === 429 ? COPY_LIMIT_ERROR : text);

/** The enabled image models of a feature, from /api/image-models; `models` is null while loading and `failed` once the request has failed. */
export function useImageModels(feature: string): { models: ImageModel[] | null; failed: boolean } {
  const [state, setState] = useState<{ models: ImageModel[] | null; failed: boolean }>({ models: null, failed: false });
  useEffect(() => {
    api<{ models: ImageModel[] }>(`/api/image-models?feature=${feature}`).then(
      (r) => setState({ models: r.models, failed: false }),
      () => setState({ models: [], failed: true }),
    );
  }, [feature]);
  return state;
}

/** The option nearest `want` (a w:h ratio by shape, a resolution by its K), else the first: a 4:5 sample on a model without 4:5 gets 3:4, a 4K one 2K. */
export function nearestOption(options: string[], want: string): string {
  if (options.includes(want)) return want;
  const value = (s: string) => {
    const [, a, b] = s.match(/^(\d+):(\d+)$/) ?? s.match(/^(\d+)(K)$/) ?? [];
    return a === undefined ? undefined : Math.log(Number(a) / (b === 'K' ? 1 : Number(b)));
  };
  const w = value(want);
  const off = (o: string) => Math.abs((value(o) ?? Infinity) - (w ?? 0));
  return w === undefined ? options[0]! : options.reduce((a, b) => (off(b) < off(a) ? b : a));
}

/** The note a refill leaves on the form, one text: what the model lacks of the ratio or resolution it asked for, then what the refill could not bring back and why (skippedNote); empty when both are fine. `kept` is the photos put back. */
export function refillNote(asked: { ratio?: string | null; resolution?: string | null }, ratio: string, resolution: string, skipped: Skipped = {}, kept = 0): string {
  const missed = [
    ...(asked.ratio && asked.ratio !== ratio ? [[`tỉ lệ ${RATIO_LABEL[asked.ratio] ?? asked.ratio}`, RATIO_LABEL[ratio] ?? ratio]] : []),
    ...(asked.resolution && asked.resolution !== resolution ? [[`độ phân giải ${asked.resolution}`, resolution]] : []),
  ];
  const settings = missed.length === 0 ? '' : `Mẫu dùng ${missed.map((m) => m[0]).join(', ')}; mô hình này không có nên đã chọn ${missed.map((m) => m[1]).join(', ')}.`;
  return [settings, skippedNote(kept, skipped)].filter(Boolean).join(' ');
}

/**
 * The model, ratio, resolution and thinking level of a Run. The chosen model stays while it is listed (until one is chosen, the recommended model that takes the inputs);
 * a ratio or resolution the model lacks falls back to its nearest, a thinking level to its first (a model with no levels has none),
 * so the options always match the model. `images` is how many inputs the Run has: a model that takes fewer is shown as not supported, and the prices include what the images after the first add.
 * `takes` adds a page's own limit (Try On's garment cap) to the automatic choice only: with no model that fits both, one that `takes` the inputs comes
 * before the first; a model it refuses can still be picked, and the page says why it cannot run.
 * `refill` sets what a sample or job asks for, and `note` says what the model could not take until the member picks a setting.
 */
export function useImageChoice(models: ImageModel[] | null, images: number, initialModel = '', takes: (m: ImageModel) => boolean = () => true) {
  const [modelId, pickModel] = useState(initialModel);
  const [wantRatio, pickRatio] = useState('auto');
  const [wantResolution, pickResolution] = useState('1K');
  const [wantThinking, setThinking] = useState('');
  const [asked, setAsked] = useState<{ ratio: string | null; resolution: string | null; modelId: string | null; modelLabel: string | null; lost: number; extra?: Skipped['extra']; store: boolean; kept: number } | null>(null);
  const fits = (m: ImageModel) => m.maxImages >= images;
  const both = (m: ImageModel) => fits(m) && takes(m);
  const chosen = models?.find((m) => m.id === modelId) ?? models?.find((m) => m.recommended && both(m)) ?? models?.find(both) ?? models?.find(takes) ?? models?.[0];
  const ratio = chosen ? nearestOption(chosen.ratios, wantRatio) : wantRatio;
  const resolution = chosen ? nearestOption(chosen.resolutions, wantResolution) : wantResolution;
  const thinking = chosen?.thinking.includes(wantThinking) ? wantThinking : chosen?.thinking[0];
  const total = (m: ImageModel, price: string) => (Number(price) + extraImagesUsd(m.extraImageUsd, images)).toFixed(4); // as POST /api/jobs reserves it
  const price = chosen && ((thinking && chosen.thinkingPrices[thinking]?.[resolution]) || chosen.prices[resolution]);
  const options: ModelOption[] = (models ?? []).map((m) => ({
    id: m.id, label: m.label, isMock: m.isMock, supported: fits(m), why: fits(m) ? undefined : `Nhận tối đa ${m.maxImages} ảnh`, estimateUsd: total(m, m.prices[resolution] ?? Object.values(m.prices)[0] ?? '0'), score: m.score, recommended: m.recommended, resolution: m.resolutions.join('/'), isNew: m.isNew, creditUsd: m.creditUsd, creditShown: m.creditShown, marks: m.total,
  }));
  const user = <T,>(set: (v: T) => void) => (v: T) => (setAsked(null), set(v));
  function refill(j: { modelId: string | null; ratio: string | null; resolution: string | null; modelLabel?: string | null; images?: unknown[]; lost?: number; extra?: Skipped['extra']; store?: boolean }) {
    if (j.modelId) pickModel(j.modelId);
    if (j.ratio) pickRatio(j.ratio);
    if (j.resolution) pickResolution(j.resolution);
    setAsked({ ratio: j.ratio, resolution: j.resolution, modelId: j.modelId, modelLabel: j.modelLabel ?? null, lost: j.lost ?? 0, extra: j.extra, store: j.store === true, kept: (j.images?.length ?? 0) - (j.extra?.count ?? 0) });
  }
  // The job's model is skipped when the list (known by now) lacks it: it is switched off or hidden, or not for this page.
  const skipped: Skipped = asked ? { lost: asked.lost, extra: asked.extra, store: asked.store, ...(models && asked.modelId && !models.some((m) => m.id === asked.modelId) && { model: { label: asked.modelLabel, instead: chosen?.label ?? null } }) } : {};
  return {
    chosen, ratio, resolution, thinking, estimate: chosen && price ? total(chosen, price) : undefined, options, modelId: chosen?.id ?? '',
    setModelId: user(pickModel), setRatio: user(pickRatio), setResolution: user(pickResolution), setThinking, refill, note: chosen && asked ? refillNote(asked, ratio, resolution, skipped, asked.kept) : '',
  };
}

/** What the reuse link reads back from a job (GET /api/jobs/:id) to refill an image page. */
export interface ReuseJob {
  feature: string;
  /** A sample's details file (`?example=`) names its photos as samples; a job or a template has uploaded images. */
  images: (Img | { sample: string })[];
  /** How many input images the job had or the template saved (GET /api/jobs/:id and /api/templates/:id; not a sample's), so the form can say how many no longer exist. */
  inputCount?: number;
  /** The job's input ids in the order sent, a deleted one's too, so each image goes back to its own slot (alignInputs). */
  inputIds?: string[];
  /** The label of the job's model, kept even once it is switched off. */
  modelLabel?: string | null;
  /** Whether the brand kit was added to the job (a job's, not a template's or a sample's), the job's store and whether that store is hidden since. */
  brand?: boolean;
  storeId?: string | null;
  storeLost?: boolean;
  /** The job's prompt: the member's own text on Image Generation without a style, a composed prompt elsewhere. */
  prompt: string | null;
  /** The member's own text, kept for reuse (Try On, the apps, and Image Generation beside a style). */
  brief: string | null;
  /** Image Generation's style (a job's or a template's); left out by a sample's details file. */
  presetId?: string | null;
  garments: number | null;
  /** Try On's pose, and the pose generator's (its own words in `poseText`). */
  pose?: string | null;
  poseText?: string | null;
  /** The pose generator's pose photo (an asset id), and the Run's pose photos that still exist (the creator's). */
  poseRef?: string | null;
  poseImages?: Img[];
  /** The pose generator's background (a value of POSE_BACKGROUNDS); null on a job from before it. */
  background?: string | null;
  /** A video edit's product swap ('product'); its photo may have been deleted since. */
  swap?: string | null;
  enhance: boolean | null;
  ratio: string | null;
  resolution: string | null;
  modelId: string | null;
  /** Motion Control's character orientation. */
  orientation?: string | null;
  /** The AI model generator's traits (JSON). */
  traits?: string | null;
  /** The multi-angle app's view. */
  view?: string | null;
  /** The breed swap app's breed (and the name swap app's). */
  breed?: string | null;
  /** The pet portrait app's style, the mockup pack's product and the name swap app's name. */
  style?: string | null;
  product?: string | null;
  name?: string | null;
  /** The product recolor app's colour (#RRGGBB) and the listing set's shot. */
  color?: string | null;
  shot?: string | null;
  /** The angle grid app's grid (an id of ANGLE_GRIDS). */
  grid?: string | null;
  /** The item of every job of the creator's batch Run (lib/apps.ts BATCH_FEATURES), which Reuse picks all again; null for any other job. */
  batchItems?: BatchItem[] | null;
}

/** Refill (`reuse` is a job's or a saved template's API path, lib/reuse.ts): reads it and hands it to `fill` when it is of `feature`; `fail` otherwise. Everything stays editable.
 * Returns Recreate in place: the same refill from another path, the URL unchanged, as Fash's Recreate. `recipe`: a company example, whose photos come
 * marked as the example's (asExample). */
export function useReuse(reuse: string | undefined, feature: string, fill: (j: Omit<ReuseJob, 'images'> & { images?: Img[]; lost?: number; recipe?: boolean }) => void, fail: (e?: unknown) => void): (from: string, recipe?: boolean) => void {
  const recreated = useRecreated();
  const { loading, notify } = useJobs();
  const [source, setSource] = useState<{ from: string; recipe?: boolean } | null>(reuse ? { from: reuse } : null); // a new object each time, so the same path refills again
  useEffect(() => {
    if (!source) return;
    const reuse = source.from;
    let stale = false; // a refill superseded (another link, or a re-run effect) must not fill or upload
    api<ReuseJob>(reuse)
      .then(async (loaded) => {
        if (stale) return;
        if (loaded.feature !== feature) return fail();
        const j = await fillBlanks(reuse, loaded);
        if (stale) return; // superseded while the member filled the blanks
        if (!j) return dropRefillQuery(); // cancelled: the form stays as it is
        if (nothingRefilled(j)) {
          notify(nothingNote(lostInputs(j), reuse)); // nothing to bring back: the form stays as it is
          return dropRefillQuery();
        }
        // A sample's photos become this member's inputs first, copied on the server.
        const samples = j.images.flatMap((i) => ('sample' in i ? [i.sample] : []));
        const images = samples.length > 0 ? await copySamples(samples) : (j.images as Img[]);
        if (stale) return; // superseded while the photos were copied
        const lost = lostInputs(j);
        if (source.recipe) {
          fill({ ...j, images: asExample(images), lost, recipe: true });
          notify(EXAMPLE_USED);
        } else {
          fill({ ...j, images, lost });
          recreated(reuse);
        }
        dropRefillQuery();
      })
      .catch(fail)
      .finally(loading(source.recipe ? 'Đang tải mẫu...' : 'Đang tải ảnh...'));
    return () => {
      stale = true;
    };
  }, [source]);
  return (from, recipe) => setSource({ from, recipe });
}

/** Uploads files through /api/assets and returns the new assets. */
/** The most files one POST /api/assets takes (MAX_FILES in lib/assets.ts); a larger pick (Advanced takes 7) goes up in batches. */
const PER_UPLOAD = 4;

/** Sample pictures as the member's own inputs, copied on the server (POST /api/assets/samples) rather than downloaded and uploaded back; `slot` files them under a form slot. */
export async function copySamples(names: string[], slot?: UploadSlot): Promise<Img[]> {
  const out: Img[] = [];
  for (let i = 0; i < names.length; i += PER_UPLOAD) out.push(...(await api<{ assets: Img[] }>('/api/assets/samples', sendJson('POST', { names: names.slice(i, i + PER_UPLOAD), slot }))).assets);
  return out;
}

/** A detail's photo as one of the form's images: a sample or a job's result is copied as the member's own input (a job cannot name an output), an input is read for its name. */
export async function photoImg(p: Photo): Promise<Img> {
  if ('sample' in p) return (await copySamples([p.sample]))[0]!;
  const a = await api<Img & { kind: string }>(`/api/assets/${p.asset}`);
  if (a.kind === 'output') return (await api<{ assets: Img[] }>('/api/assets/copy', sendJson('POST', { assetId: a.id }))).assets[0]!;
  return { id: a.id, filename: a.filename };
}

/** What a slot takes: the types and size POST /api/assets accepts (it checks the bytes; the browser's type and size are checked first, to say why before sending). */
const KINDS = {
  image: { what: 'Ảnh', types: ['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp'], formats: 'JPEG, PNG hoặc WebP', max: MAX_BYTES },
  video: { what: 'Video', types: ['video/mp4', 'video/quicktime'], formats: 'MP4 hoặc MOV', max: MAX_VIDEO_BYTES },
  audio: { what: 'Tệp âm thanh', types: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'], formats: 'MP3 hoặc WAV', max: MAX_AUDIO_BYTES },
};
export type UploadKind = keyof typeof KINDS;
const wrongType = (kind: UploadKind, name = '') => `${KINDS[kind].what}${name && ` "${name}"`} không đúng định dạng: chỉ nhận ${KINDS[kind].formats}.`;
const tooLarge = (kind: UploadKind, name = '') => `${KINDS[kind].what}${name && ` "${name}"`} quá lớn: tối đa ${KINDS[kind].max / 1024 / 1024} MB.`;
/** A file refused before it is sent; the message says why. */
class Refused extends Error {}

/** What to show for a failed upload: the file's format or size (seen here or by the server), a store that was hidden, else the network or the server. */
export function uploadError(e: unknown, kind: UploadKind = 'image'): string {
  if (e instanceof Refused) return e.message;
  if (e instanceof ApiError && e.status === 413) return tooLarge(kind);
  if (e instanceof ApiError && e.status === 415) return wrongType(kind);
  if (e instanceof ApiError && e.status === 429) return e.message; // the hourly upload cap, worded for the member
  if (e instanceof ApiError && e.status === 400) return 'Cửa hàng đã chọn không còn dùng được. Hãy chọn cửa hàng khác rồi tải lên lại.'; // the page always sends 1-4 files, so only its store is refused
  return kind === 'image' ? UPLOAD_ERROR : `Không tải ${KINDS[kind].what.toLowerCase()} lên được do lỗi mạng hoặc máy chủ. Hãy thử lại.`;
}

/** A photo re-encoded, and scaled down if need be, until it is at most `max` bytes; null when the browser cannot read or encode it. */
export async function shrinkImage(f: File, max: number): Promise<File | null> {
  try {
    const bitmap = await decodeOptimizerImage(f);
    const format = f.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'; // WebP keeps a PNG's transparency
    for (let scale = 1; scale > 0.3; scale *= 0.7) {
      const blob = await optimizeImage(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale), format);
      if (blob.size <= max) return new File([blob], `${f.name.replace(/\.[^.]+$/, '')}.${format === 'image/jpeg' ? 'jpg' : 'webp'}`, { type: format });
    }
  } catch {
    // undecodable, too large to decode, or a format the browser cannot encode: the caller refuses the file
  }
  return null;
}

/**
 * Uploads files of one kind; a file of another type is refused, and one over the size is shrunk if it is a photo (else refused), before anything is sent (a file the browser gives no type is left to the server).
 * `storeId` tags them with the store chosen on the page and `slot` with the form slot they went into, for the uploaded-photos picker's filters.
 */
export async function uploadImages(files: File[], kind: UploadKind = 'image', storeId = '', slot?: UploadSlot): Promise<Img[]> {
  const ready: File[] = [];
  for (const f of files) {
    if (f.type && !KINDS[kind].types.includes(f.type)) throw new Refused(wrongType(kind, f.name));
    // A photo over the limit is shrunk here instead of refused; one the browser cannot shrink keeps the refusal.
    const fit = f.size <= KINDS[kind].max ? f : kind === 'image' ? await shrinkImage(f, KINDS[kind].max) : null;
    if (!fit) throw new Refused(tooLarge(kind, f.name));
    ready.push(fit);
  }
  const out: Img[] = [];
  for (let i = 0; i < ready.length; i += PER_UPLOAD) {
    const form = new FormData();
    for (const f of ready.slice(i, i + PER_UPLOAD)) form.append('file', f);
    if (storeId) form.append('storeId', storeId);
    if (slot) form.append('slot', slot);
    out.push(...(await api<{ assets: Img[] }>('/api/assets', { method: 'POST', body: form })).assets);
  }
  return out;
}

/**
 * Uploads one reference video straight to R2 for the /analyze page, past the request-body and tunnel caps: presign, PUT the
 * file to storage, then record the input asset. A wrong type or an over-size file is refused before anything is sent.
 */
export async function uploadVideoDirect(file: File, storeId = ''): Promise<RefVideo> {
  if (file.type && !KINDS.video.types.includes(file.type)) throw new Refused(wrongType('video', file.name));
  if (file.size > MAX_VIDEO_BYTES_R2) throw new Refused(`Video${file.name && ` "${file.name}"`} quá lớn: tối đa ${MAX_VIDEO_BYTES_R2 / 1024 / 1024} MB.`);
  const contentType = file.type || 'video/mp4';
  const pre = await api<{ assetId: string; url: string } | { fallback: true }>('/api/assets/presign-video', sendJson('POST', { contentType, size: file.size }));
  if ('fallback' in pre) {
    const [img] = await uploadImages([file], 'video', storeId);
    return { id: img!.id, filename: img!.filename, durationMs: 0, bytes: file.size };
  }
  const { assetId, url } = pre;
  const put = await fetch(url, { method: 'PUT', headers: { 'content-type': contentType }, body: file });
  if (!put.ok) throw new Error(`R2 PUT ${put.status}`);
  const { asset } = await api<{ asset: { id: string; filename: string; durationMs: number | null; bytes: number } }>(
    '/api/assets/finalize-video',
    sendJson('POST', { assetId, filename: file.name, storeId: storeId || undefined }),
  );
  return { id: asset.id, filename: asset.filename, durationMs: asset.durationMs ?? 0, bytes: asset.bytes };
}

/**
 * The images a paste (Ctrl+V) hands an upload slot: the clipboard's image files, unless the paste is words going into a text box.
 * Pasting a screenshot with focus in a prompt box still fills the slot, since a box takes no picture.
 */
export function pastedImages(target: { closest?: (sel: string) => unknown } | null, data: { files: ArrayLike<File>; types: readonly string[] } | null): File[] {
  if (!data) return [];
  const images = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
  if (images.length > 0 && data.types.includes('text/plain') && target?.closest?.('input, textarea, [contenteditable="true"]')) return [];
  return images;
}

/** What a slot's drop reads, from React's drag event or the DOM's. */
type Drag = { preventDefault(): void; dataTransfer: DataTransfer };

/**
 * One labelled upload slot: its thumbnails with a remove button each, and a tile that opens the file picker until the slot is full.
 * `samples` (sample names, lib/samples.ts) show while the slot is empty, as on the live Try On; a click hands the name to `onSample`, which copies it on the server.
 * `icon` is the empty slot's icon: a picture by default, a plus on Advanced's wide slot, as on the live page.
 * `onPick` adds the "Ảnh đã tải" link to the label's line while the slot has room (a one-photo slot always: a pick replaces its photo); `storeId` is the page's store, its first filter.
 * `slot` is the picker's first category, for a slot whose label names another page's category (Image Generation's reference photos); by default the label's.
 * `shelf` false drops «Từ kệ sản phẩm» from a slot no product photo goes in that its label does not tell apart (an app's person or pet photo).
 * `addRef` is the add button, for a page that moves focus to it.
 * `count` shows how many photos the slot holds of its `max` ("3/13") beside its name once it holds one, or from "0/14" on with 'always' (Image
 * Generation's strip, where the count is the only sign of the limit); more than `max` (a model with a lower cap chosen since) reads as an error.
 * `zone` widens the drop target to a box around the slot (Image Generation's whole prompt bar), so a file dropped beside the small tile is not lost.
 * `check` false leaves out the size and light warning (PhotoCheck) where a line of text has no room: Image Generation's compact prompt bar.
 */
export function Slot({ label, empty, inputLabel, images, max, busy, onAdd, onRemove, samples = [], onSample, icon = 'image', onBrowse, onPick, storeId, optional, slot, shelf = true, addRef, extra, count, zone, one, check = true }: { label: string; empty: string; inputLabel: string; images: Img[]; max: number; busy: boolean; onAdd: (files: File[]) => void; onRemove: (id: string) => void; samples?: string[]; onSample?: (name: string) => void; icon?: IconName; onBrowse?: () => void; onPick?: (img: Img) => void; storeId?: string; optional?: boolean; slot?: UploadSlot; shelf?: boolean; addRef?: Ref<HTMLButtonElement>; extra?: ReactNode; count?: boolean | 'always'; zone?: RefObject<HTMLElement | null>; one?: boolean; check?: boolean }) {
  const hydrated = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [cut, setCut] = useState(0); // how many files a drop or a pick kept when it had more than the slot has room for
  const labelId = useId();
  const countId = useId();
  const full = images.length >= max;
  // A one-photo slot, or a slot of several holding one with `one` (a bulk app's), shows it whole; the latter keeps a small add tile in its corner.
  const whole = images.length === 1 && (max === 1 || !!one);
  const offer = images.length === 0 ? samples : [];
  const box = useRef<HTMLDivElement>(null);
  const room = hydrated && !full && !busy;
  // A pasted image (a screenshot of a garment or a model) goes to the first slot on the page with room, as InvokeAI's paste does.
  useEffect(() => {
    if (!room) return;
    const onPaste = (e: ClipboardEvent) => {
      if (document.querySelector('.slot[data-room]') !== box.current) return;
      const files = pastedImages(e.target as Element | null, e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      add(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });
  function add(files: File[]) {
    const room = max - images.length;
    setCut(files.length > room ? room : 0);
    onAdd(files.slice(0, room));
  }
  // A photo dragged from History or the Examples goes through the page's own put (a click's), in the role this slot gives; a full slot, or one the History's photos do not go to, is no target.
  const photoRole = room ? dropRole(slot ?? slotOfLabel(label)) : undefined;
  // Only files and photos: words dragged into a prompt box inside the zone go there.
  const carries = (e: Drag) => isPhotoDrag(e) || e.dataTransfer.types.includes('Files');
  function onDragOver(e: Drag) {
    if (!carries(e) || (isPhotoDrag(e) && !photoRole)) return;
    e.preventDefault();
    setOver(true);
  }
  function onDrop(e: Drag) {
    if (!carries(e)) return;
    e.preventDefault();
    setOver(false);
    if (isPhotoDrag(e)) return photoRole && dropPhoto(photoRole);
    if (hydrated && !full && !busy) add([...e.dataTransfer.files]);
  }
  // The zone: a drop inside a dialog opened from it (Modal has no portal) is that dialog's; a full or busy strip shows no outline, still keeps the
  // browser from opening a dropped file, and hands the files to the page, whose upload says the strip is full.
  useEffect(() => {
    const el = zone?.current;
    if (!el) return;
    const on = (f: (e: Drag) => void) => (e: globalThis.DragEvent) => void (e.dataTransfer && !(e.target as Element).closest('dialog') && f(e as Drag));
    const over = on((e) => (room || isPhotoDrag(e) ? onDragOver(e) : carries(e) && e.preventDefault()));
    const leave = (e: globalThis.DragEvent) => !el.contains(e.relatedTarget as Node | null) && setOver(false);
    const drop = on((e) => (room || isPhotoDrag(e) || !carries(e) ? onDrop(e) : (e.preventDefault(), hydrated && !busy && onAdd([...e.dataTransfer.files]))));
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', leave);
    el.addEventListener('drop', drop);
    return () => (el.removeEventListener('dragover', over), el.removeEventListener('dragleave', leave), el.removeEventListener('drop', drop));
  });
  const labelText = (
    <span id={labelId} className="field-label">
      {label}
      {optional && <span className="sr-only"> (tuỳ chọn)</span>}
    </span>
  );
  // "3/13" on screen; a screen reader hears "3 trên 13 ảnh trang phục", as a bare fraction reads badly.
  const counter = count && !whole && (images.length > 0 || count === 'always') && (
    <span className="slot-count" data-over={images.length > max || undefined}>
      <span aria-hidden="true">
        {images.length}/{max}
      </span>
      <span id={countId} className="sr-only">
        {`${images.length} trên ${max} ${inputLabel.toLowerCase()}`}
      </span>
    </span>
  );
  // An optional slot shows the optional pill beside its name, as the prompt boxes do.
  const name = optional ? (
    <span className="optional-head">
      {labelText}
      <span className="choice-optional" aria-hidden="true">
        Tuỳ chọn
      </span>
    </span>
  ) : (
    labelText
  );
  return (
    <div className="field">
      {onPick || counter ? (
        <div className="field-head">
          {name}
          {counter}
          {onPick && (!full || max === 1) && <UploadedPhotos name={`Ảnh đã tải cho ${label}`} taken={images} disabled={!hydrated || busy} storeId={storeId} slot={slot ?? slotOfLabel(label)} onPick={(img) => (setCut(0), onPick(img))} />}
          {onPick && (!full || max === 1) && shelf && offersShelf(slot ?? slotOfLabel(label)) && <ShelfPicker name={`Từ kệ sản phẩm cho ${label}`} taken={images} disabled={!hydrated || busy} storeId={storeId} onPick={(img) => (setCut(0), onPick(img))} />}
        </div>
      ) : (
        name
      )}
      <div ref={box} className="slot" role="group" aria-labelledby={labelId} aria-describedby={counter ? countId : undefined} data-room={(room && !(one && images.length > 0)) || undefined} data-over={over} data-one={whole || undefined} {...(!zone && { onDragOver, onDragLeave: () => setOver(false), onDrop })}>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple={max > 1}
          hidden
          aria-label={inputLabel}
          disabled={!hydrated}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            add(files);
          }}
        />
        {images.length > 0 && (
          <ul className="slot-thumbs" aria-label={`${label}: ảnh đã chọn`}>
            {images.map((i) => (
              <li key={i.id}>
                <img src={i.url ?? thumbUrl(i.id)} alt={i.filename} />
                {whole && (
                  <span className="slot-chip" aria-hidden="true">
                    {label}
                  </span>
                )}
                <button type="button" aria-label={`Bỏ ảnh ${i.filename}`} onClick={() => (setCut(0), onRemove(i.id))}>
                  <Icon name="x" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {extra}
        {offer.length > 0 && (
          <ul className="slot-samples" aria-label={`${label}: ảnh mẫu`}>
            {offer.map((name, i) => (
              <li key={name}>
                <button type="button" aria-label={`Dùng ảnh mẫu ${i + 1} cho ${label}`} disabled={!hydrated || busy} onClick={() => onSample?.(name)}>
                  <img src={sampleThumb(name)} alt="" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {/* Empty, the whole slot is the upload button, a grey circle over its hint as on the live pages; with images, a small tile adds more. */}
        {!full && (
          <button ref={addRef} type="button" className="slot-add" aria-haspopup={onBrowse ? 'dialog' : undefined} title={images.length === 0 ? empty : undefined} disabled={!hydrated || busy} onClick={() => (onBrowse ? onBrowse() : input.current?.click())}>
            <span className="slot-icon" aria-hidden="true">
              <Icon name={images.length === 0 && offer.length === 0 ? icon : 'plus'} size={16} />
              {offer.length > 0 && <span>Tải lên</span>}
            </span>
            {/* Named by its text, so the name holds the hint it shows (WCAG 2.5.3 Label in Name); the shown name and pill are said here once. */}
            <span className="sr-only">{`Tải lên ${label}${optional ? ', tuỳ chọn' : ''}`}</span>
            {/* A half-width slot shows just its name, as on the live pages; the full hint is its tooltip there. */}
            {images.length === 0 && offer.length === 0 && <span className="slot-hint">{empty}</span>}
            {images.length === 0 && offer.length === 0 && (
              <span className="slot-name" aria-hidden="true">
                {label}
              </span>
            )}
            {/* A half-width tile has no room beside its name, so the optional pill takes a line of its own under it. */}
            {optional && images.length === 0 && offer.length === 0 && (
              <span className="choice-optional slot-optional" aria-hidden="true">
                Tuỳ chọn
              </span>
            )}
            {onBrowse && <span className="sr-only"> hoặc chọn ảnh có sẵn</span>}
          </button>
        )}
      </div>
      <ExampleNote images={images} />
      {check && <PhotoCheck images={images} />}
      {cut > 0 && (
        <p className="help" role="status">
          Chỉ lấy {cut} ảnh đầu.
        </p>
      )}
    </div>
  );
}

/** One quiet line over Run with what it will make (model, ratio, length, sound), so the choices lower in a scrolled form stay in sight. */
export function RunSummary({ items }: { items: (string | false | null | undefined)[] }) {
  const shown = items.filter(Boolean);
  return shown.length > 0 ? (
    <p className="run-summary" aria-hidden="true">
      {shown.join(' · ')}
    </p>
  ) : null;
}

/** The tab strip of a page: arrows, Home and End move between the tabs. */
export function WorkTabs<T extends string>({ prefix, tabs, labels, shown, onSelect }: { prefix: string; tabs: T[]; labels: Record<T, string>; shown: T; onSelect: (t: T) => void }) {
  function onKey(e: KeyboardEvent) {
    const i = tabs.indexOf(shown);
    const moves: Record<string, number> = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    const next = moves[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onSelect(tabs[next]!);
    document.getElementById(`${prefix}-tab-${tabs[next]}`)?.focus();
  }
  return (
    <div className="tabs" role="tablist" aria-label="Khu vực làm việc" onKeyDown={onKey}>
      {tabs.map((t) => (
        <button key={t} type="button" role="tab" id={`${prefix}-tab-${t}`} aria-selected={shown === t} aria-controls={shown === t ? `${prefix}-panel-${t}` : undefined} tabIndex={shown === t ? 0 : -1} onClick={() => onSelect(t)}>
          {labels[t]}
        </button>
      ))}
    </div>
  );
}

/** A form's status line. On a phone Run leaves the form on screen, so a sent job's line also opens the History tab it names. */
export function FormNotice({ text, onHistory }: { text: string; onHistory?: () => void }) {
  if (!text) return null;
  // shortcut: keyed on the line's own ending (tab "Lịch sử".), true of every sent line today; pass a flag instead if one is ever worded otherwise.
  const toHistory = onHistory && /tab "Lịch sử"\.$/.test(text);
  return (
    <p role="status">
      {text}
      {toHistory && (
        <>
          {' '}
          <button type="button" className="notice-link" onClick={onHistory}>
            Xem Lịch sử
          </button>
        </>
      )}
    </p>
  );
}

/** The model, resolution and ratio fields, shown locked while no model is enabled, so the form keeps its shape; the run button's notice says why. */
export function LockedFields({ loading = false, labels = ['Mô hình', 'Độ phân giải', 'Tỉ lệ'] }: { loading?: boolean; labels?: string[] }) {
  return (
    <div className="locked-fields" data-loading={loading || undefined} aria-hidden="true">
      {labels.map((label, i) => (
        <div key={label} className="field">
          <span className="field-label">{label}</span>
          <span className="select-trigger locked">{loading ? '…' : i === 0 && labels.length === 3 ? 'Chưa bật mô hình' : '—'}</span>
        </div>
      ))}
    </div>
  );
}

const aspectOf = (ratio: string): string => (/^\d+:\d+$/.test(ratio) ? ratio.replace(':', ' / ') : '1 / 1');

export const GALLERY_SIZE_KEY = 'cvs.gallery.size';
export const HISTORY_SIZE_KEY = 'cvs.history.size';

/** A size slider's stop (0 the smallest), remembered per browser under `key`; blocked storage keeps `initial`. */
export function useSize(key: string, last = 2, initial = 1): [number, (next: number) => void] {
  const [size, setSize] = useState(initial);
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(key) ?? initial);
      if (Number.isInteger(saved) && saved >= 0 && saved <= last) setSize(saved);
    } catch {}
  }, [key, last, initial]);
  function resize(next: number) {
    setSize(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {}
  }
  return [size, resize];
}

/** The tile-size slider above a gallery or history, as on Fash: it shares the tab row from 1024 px. */
export function SizeSlider({ size, last = 2, onChange }: { size: number; last?: number; onChange: (next: number) => void }) {
  return (
    <div className="gallery-tools">
      <label className="library-size">
        <span className="sr-only">Cỡ ô</span>
        <Icon name="library" />
        <input type="range" min={0} max={last} step={1} value={size} onChange={(e) => onChange(Number(e.target.value))} aria-valuetext={size === 0 ? 'Nhỏ' : size === last ? 'Lớn' : 'Vừa'} />
        <Icon name="ratio" />
      </label>
    </div>
  );
}

/** The company's latest outputs of one Library `kind` (`try_on`, `image` or, with `video`, `marketing`) in a masonry of columns; 24 at a time.
 * `cols` is the column count below 1024 px, up to 1536 px and above; from 1024 px a slider (as on Fash) shows one column more or less, remembered per browser.
 * `samples` names the fixed sample tiles shown first: the uploaded samples `<samples><n>.jpg` (or `.mp4` with a `.jpg` poster for `video`). */
/** A tile of a photo dialog: its photo, or with no `src` a tile of words: with a `note` line the pose step's "Không chọn tư thế", without one a pose that
 * has no picture yet, by its name; `caption` is a name shown over the photo's foot, as Fash's model and pose names; `pressed` marks the current choice. */
type PhotoTile = { key: string; src?: string; label: string; caption?: string; note?: string; pressed?: boolean; pick: () => void };

/** A photo dialog of a slot, as on Fash (Marketing's model and product, Try On's model, garments and background): the photos to pick, 4 per row of 3:4 portraits, after an upload tile that also takes a dropped photo (with `onFile`) and an optional `create` tile (Try On's own model). A tile that opens a deeper list (a model's poses, a category) sets the dialog again after it closes; `onBack` returns. `filter` shows above the photos. */
export function PhotoDialog({ open, title, sub, tiles, busy, onFile, onClose, onBack, mine, groups = [], filter, create }: { open: boolean; title: string; sub?: string; tiles: PhotoTile[]; busy: boolean; onFile?: (files: File[]) => void; onClose: () => void; onBack?: () => void; mine?: { title: string; tiles: PhotoTile[] }; groups?: { title: string; tiles: PhotoTile[] }[]; filter?: ReactNode; create?: { label: string; onClick: () => void } }) {
  const tile = (t: PhotoTile) => (
    <button key={t.key} type="button" className={t.src ? undefined : t.note ? 'photo-none' : 'photo-name'} aria-label={t.label} aria-describedby={t.note ? `${ids.note}-${t.key}` : undefined} aria-pressed={t.pressed} disabled={busy} onClick={() => (onClose(), t.pick())}>
      {t.src ? open && <img src={t.src} alt="" /> : <strong>{t.label}</strong>}
      {t.note && <span id={`${ids.note}-${t.key}`}>{t.note}</span>}
      {t.src && t.caption && <span className="photo-caption">{t.caption}</span>}
    </button>
  );
  const [over, setOver] = useState(false);
  const ids = { head: useId(), upload: useId(), hint: useId(), note: useId() };
  // A drop can carry any file and still lands while busy, so it is checked here; the picker already filters on accept.
  const take = (photo: File | undefined) => {
    if (photo && !busy) (onClose(), onFile?.([photo]));
  };
  return (
    <Modal open={open} onClose={onClose} label={title} className="choice-dialog">
      <h2 aria-labelledby={onBack ? ids.head : undefined}>
        {onBack && (
          <button type="button" className="photo-back" aria-label="Quay lại" onClick={onBack}>
            <Icon name="left" size={16} />
          </button>
        )}
        <span id={ids.head}>{title}</span>
      </h2>
      {sub && <p className="modal-sub">{sub}</p>}
      {filter}
      <div className="choice-grid model-grid">
        {onFile && (
          <label
            className="model-upload"
            data-over={over || undefined}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => (e.preventDefault(), setOver(false), take([...e.dataTransfer.files].find((f) => f.type.startsWith('image/'))))}
          >
            <Icon name="upload" size={20} />
            <span className="model-upload-title" id={ids.upload}>
              Tải lên ảnh của bạn
            </span>
            <span className="model-upload-hint" id={ids.hint}>
              hoặc kéo thả ảnh vào đây
            </span>
            <input type="file" accept="image/*" className="sr-only" aria-labelledby={ids.upload} aria-describedby={ids.hint} disabled={busy} onChange={(e) => take(e.target.files?.[0])} />
          </label>
        )}
        {create && (
          <button type="button" className="choice-add-card" disabled={busy} onClick={create.onClick}>
            <Icon name="wand" size={20} />
            {create.label}
          </button>
        )}
        {tiles.map(tile)}
      </div>
      {/* Headed groups of photos (Jewelry Try-On's templates), then the member's own photos of this slot under their own heading, as Fash's My Models. */}
      {[...groups, ...(mine ? [mine] : [])].map(
        (g) =>
          g.tiles.length > 0 && (
            <section key={g.title} aria-label={g.title}>
              <h3 className="photo-mine">{g.title}</h3>
              <div className="choice-grid model-grid">{g.tiles.map(tile)}</div>
            </section>
          ),
      )}
    </Modal>
  );
}

/** The tiles of the "Người mẫu AI" group of a photo dialog: each saved model's picture (an input asset), picked as an uploaded photo is. */
export const fashionTiles = (models: FashionModelItem[], onPick: (img: Img) => void): PhotoTile[] =>
  models.map((m) => ({ key: m.id, src: thumbUrl(m.assetId), label: `Dùng người mẫu AI ${m.name}`, caption: m.name, pick: () => onPick({ id: m.assetId, filename: m.name }) }));

/**
 * "Ảnh đã tải": a button that opens the member's own photos uploaded on any page (GET /api/assets?recent=uploads, newest first), shared by Create, Try On,
 * Image Generation and Marketing Studio. A pick hands the asset to `onPick` as an upload would (the same id, nothing sent again); photos already in the
 * form (`taken`) are left out, as a job takes each input once. The list is read on every open, so a photo just uploaded elsewhere is there.
 * A store filter narrows it to the photos uploaded with a store chosen; it opens on the page's store (`storeId`), else on every store.
 */
export function UploadedPhotos({ name, taken, disabled, onPick, storeId = '', slot, className = 'link-button uploads-link', children = 'Ảnh đã tải' }: { name?: string; taken: Img[]; disabled?: boolean; onPick: (img: Img) => void; storeId?: string; slot?: UploadSlot; className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [store, setStore] = useState('');
  const [kind, setKind] = useState<UploadSlot | ''>('');
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [list, setList] = useState<Img[] | 'failed' | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true; // a later filter's answer wins over a slower earlier one
    setList(null);
    api<{ assets: Img[] }>(`/api/assets?recent=uploads${store ? `&storeId=${encodeURIComponent(store)}` : ''}${kind ? `&slot=${kind}` : ''}`).then(
      (r) => live && setList(r.assets),
      () => live && setList('failed'),
    );
    return () => void (live = false);
  }, [open, store, kind]);
  function show() {
    setOpen(true);
    setStore(storeId);
    setKind(slot ?? '');
    if (stores.length === 0) api<{ stores: StoreOption[] }>('/api/stores').then((r) => setStores(r.stores), () => undefined); // without the list the filter offers every store only
  }
  const shown = Array.isArray(list) ? list.filter((a) => !taken.some((t) => t.id === a.id)) : [];
  const offersModels = AI_MODEL_SLOTS.includes(slot);
  const ai = usable(useFashionModels(open && offersModels).models ?? []).filter((m) => !taken.some((t) => t.id === m.assetId));
  const sub =
    list === null ? 'Đang tải ảnh...' : list === 'failed' ? 'Không tải được ảnh đã tải. Hãy đóng và mở lại.' : shown.length === 0 ? (ai.length > 0 ? 'Chưa có ảnh đã tải nào khác. Bạn có thể chọn một người mẫu AI bên dưới.' : kind ? `Chưa có ảnh ${UPLOAD_SLOTS[kind].toLowerCase()} nào khác. Chọn "Tất cả mục" để xem mọi ảnh.` : store ? 'Chưa có ảnh nào khác của cửa hàng này. Chọn "Tất cả cửa hàng" để xem mọi ảnh.' : 'Chưa có ảnh nào khác. Ảnh bạn tải lên ở mọi trang sẽ hiện ở đây.') : kind ? `Ảnh bạn đã tải cho mục ${UPLOAD_SLOTS[kind]}, mỗi ảnh một lần, mới nhất trước.` : 'Ảnh bạn đã tải lên ở mọi trang, mỗi ảnh một lần, mới nhất trước.';
  return (
    <>
      {/* An icon-only button (Image Generation's bar) takes its name as a tooltip too. */}
      <button type="button" className={className} aria-label={name} title={typeof children === 'string' ? undefined : name} aria-haspopup="dialog" disabled={disabled} onClick={show}>
        {children}
      </button>
      <PhotoDialog
        open={open}
        title="Ảnh đã tải"
        sub={sub}
        tiles={shown.map((a) => ({ key: a.id, src: thumbUrl(a.id), label: `Dùng ${a.filename}`, pick: () => onPick(a) }))}
        groups={offersModels ? [{ title: 'Người mẫu AI', tiles: fashionTiles(ai, onPick) }] : []}
        busy={false}
        onClose={() => setOpen(false)}
        filter={
          <div className="uploads-filter">
            <Select label="Lọc theo mục" icon="image" heading="Lọc theo mục" value={kind} options={[{ value: '', label: 'Tất cả mục' }, ...(Object.keys(UPLOAD_SLOTS) as UploadSlot[]).map((k) => ({ value: k, label: UPLOAD_SLOTS[k] }))]} onChange={(v) => setKind(v as UploadSlot | '')} />
            <StorePicker label="Lọc theo cửa hàng" heading="Lọc theo cửa hàng" value={store} stores={stores} noneLabel="Tất cả cửa hàng" onChange={setStore} />
          </div>
        }
      />
    </>
  );
}

/** Fash's card actions on a sample with a details file, shown on hover: Recreate at the foot; Use Result (a picture), download and open at the side. */
function SampleActions({ name }: { name: string }) {
  const form = useForm();
  const from = exampleFrom({ example: name.replace(/\.(mp4|jpg)$/, '') });
  if (!form || !from) return null;
  return (
    <>
      <div className="card-actions">
        {name.endsWith('.jpg') && form.result && (
          <button type="button" aria-label="Dùng kết quả" title="Dùng kết quả" onClick={() => form.result!({ sample: name })}>
            <Icon name="right" />
          </button>
        )}
        <a href={`/api/samples/${name}`} download={name} aria-label="Tải xuống" title="Tải xuống">
          <Icon name="download" />
        </a>
        <a href={`/api/samples/${name}`} target="_blank" rel="noreferrer" aria-label="Mở bản gốc trong tab mới" title="Mở bản gốc trong tab mới">
          <Icon name="external" />
        </a>
      </div>
      <button type="button" className="card-recreate" onClick={() => form.recreate(from)}>
        Dùng lại
      </button>
    </>
  );
}

/** A result on an Examples tab, as GET /api/examples lists it. */
interface OrderRow {
  id: string;
  videoAssetId: string;
  posterAssetId: string | null;
  ratio: string;
  modelLabel: string;
}

/** An Admin's order for the results on a page's Examples tab: drag a row or move it with its buttons, then save. The fixed samples always come first. */
export function ExampleOrder({ feature, onSaved }: { feature: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<OrderRow[] | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [moved, setMoved] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function show() {
    setOpen(true);
    setRows(null);
    setMoved('');
    setProblem('');
    try {
      setRows((await api<{ examples: OrderRow[] }>(`/api/examples?feature=${feature}`)).examples);
    } catch {
      setProblem('Không tải được các ví dụ.');
    }
  }
  function move(from: number, to: number) {
    if (!rows || to < 0 || to >= rows.length || from === to) return;
    const row = rows[from]!;
    setRows((cur) => {
      const next = [...cur!];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
    setMoved(`${row.modelLabel}: vị trí ${to + 1}`);
  }
  async function save() {
    setBusy(true);
    setProblem('');
    try {
      await api('/api/examples', sendJson('PUT', { feature, ids: rows!.map((r) => r.id) }));
      setOpen(false);
      onSaved();
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 409 ? 'Tab Ví dụ vừa thay đổi. Đóng rồi mở lại để sắp xếp.' : 'Không lưu được thứ tự.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="link-button example-order-open" onClick={() => void show()}>
        Sắp xếp ví dụ
      </button>
      <Modal open={open} onClose={() => setOpen(false)} label="Sắp xếp ví dụ" className="choice-dialog">
        <h2>Sắp xếp ví dụ</h2>
        <p className="muted">Kéo một dòng, hoặc dùng nút lên, xuống. Mẫu cố định luôn đứng trước.</p>
        {rows === null ? (
          !problem && (
            <p role="status" className="muted">
              Đang tải...
            </p>
          )
        ) : (
          <ol className="example-order" aria-label="Thứ tự ví dụ">
            {rows.map((r, i) => (
              <li
                key={r.id}
                draggable
                data-dragging={dragged === i || undefined}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', r.id); // Firefox starts a drag only with data
                  e.dataTransfer.effectAllowed = 'move';
                  setDragged(i);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragged !== null && dragged !== i) (move(dragged, i), setDragged(i));
                }}
                onDrop={(e) => e.preventDefault()}
                onDragEnd={() => setDragged(null)}
              >
                <img src={thumbUrl(r.posterAssetId ?? r.videoAssetId)} alt="" draggable={false} />
                <span>
                  {i + 1}. {r.modelLabel}, {r.ratio}
                </span>
                <button type="button" className="icon-button" aria-label={`Lên trước: ${i + 1}. ${r.modelLabel}`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                  ↑
                </button>
                <button type="button" className="icon-button" aria-label={`Ra sau: ${i + 1}. ${r.modelLabel}`} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)}>
                  ↓
                </button>
              </li>
            ))}
          </ol>
        )}
        <p className="sr-only" role="status">
          {moved}
        </p>
        {problem && <p className="error">{problem}</p>}
        <div className="actions">
          <button type="button" disabled={busy || rows === null} onClick={() => void save()}>
            Lưu thứ tự
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            Huỷ
          </button>
        </div>
      </Modal>
    </>
  );
}

/** The Library's item detail, loaded when a company result is first opened, so these pages do not carry the Library in their bundle. */
export const ClipDetail = dynamic(() => import('./Library').then((m) => m.ClipDetail), { ssr: false });

/**
 * An Examples tab's filter by the product an Admin tagged its results with (lib/product-types.ts): "Tất cả" and each type the results carry,
 * nothing while none carries one. `value` is the chosen type, '' for all.
 */
export function ProductTypeFilter({ items, value, onChange }: { items: Clip[]; value: string; onChange: (type: string) => void }) {
  const types = Object.keys(PRODUCT_TYPES).filter((t) => items.some((c) => c.productType === t));
  if (types.length === 0) return null;
  return (
    <div className="kinds" role="group" aria-label="Lọc theo loại hàng">
      {['', ...types].map((t) => (
        <button key={t} type="button" aria-pressed={value === t} onClick={() => onChange(t)}>
          {t ? PRODUCT_TYPES[t] : 'Tất cả'}
        </button>
      ))}
    </div>
  );
}

/** The chosen type while some result still carries it, else '' (all), so a filter never empties the tab once its last such result is gone. */
export const shownType = (items: Clip[], chosen: string): string => (items.some((c) => c.productType === chosen) ? chosen : '');

/** The Examples grids' wait while their list is read: grey tiles, so nothing else (a stand-in picture) shows first. */
export function TileSkeleton() {
  return (
    <div className="grid library-skeleton" style={{ '--card-min': '10rem' } as CSSProperties} role="status">
      <span className="sr-only">Đang tải...</span>
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className="skeleton" />
      ))}
    </div>
  );
}

/** A tile's picture, which fades in over the tile's own fill once it has loaded (see `.tile-img`). */
export function TileImg(props: ImgHTMLAttributes<HTMLImageElement> & { alt: string }) {
  const [loaded, setLoaded] = useState(false);
  return <img {...props} className={loaded ? 'tile-img loaded' : 'tile-img'} onLoad={() => setLoaded(true)} onError={() => setLoaded(true)} />;
}

/**
 * `feature` is the page's own feature when `kind` is a narrower Library kind (Marketing Studio's format), which the Admin's example order still goes by.
 * `format` keeps the fixed samples of that Marketing format only: a sample names it in its details file, and one without a file is UGC.
 */
export function Gallery({ kind, feature = kind, label, emptyText, video = false, cols = [2, 3, 4], samples, format }: { kind: string; feature?: string; label: string; emptyText: string; video?: boolean; cols?: [number, number, number]; samples?: string; format?: string }) {
  const have = useSamples();
  const baseOf = (name: string) => name.replace(/\.(mp4|jpg)$/, '');
  const numbered = samples ? numberedSamples(have, samples, video ? 'mp4' : 'jpg') : [];
  const [formatOf, setFormatOf] = useState<Record<string, string>>({}); // a sample's format from its details file, once read
  const askedFormat = useRef(new Set<string>());
  useEffect(() => {
    if (!format) return;
    for (const name of numbered) {
      const id = baseOf(name);
      if (!have.has(`${id}.json`) || askedFormat.current.has(id)) continue;
      askedFormat.current.add(id);
      api<{ format?: string | null }>(`/api/samples/${id}.json`).then(
        (d) => setFormatOf((cur) => ({ ...cur, [id]: isParamFormat(d.format) ? d.format : 'ugc' })),
        () => setFormatOf((cur) => ({ ...cur, [id]: format })), // unreadable: show the sample rather than hide it
      );
    }
  }, [format, have]);
  const sampleTiles = numbered.filter((name) => !format || (have.has(`${baseOf(name)}.json`) ? formatOf[baseOf(name)] : 'ugc') === format);
  const readingFormats = !!format && numbered.some((name) => have.has(`${baseOf(name)}.json`) && formatOf[baseOf(name)] === undefined);
  /** Every sample opens in place (SampleDetail); the ones with a details file show its prompt and settings too. */
  const detailed = sampleTiles.filter((n) => have.has(`${baseOf(n)}.json`));
  const [open, setOpen] = useState<number | null>(null);
  const [detail, setDetail] = useState<string | null>(null); // the id of a company result open in place, as in the Library
  const form = useForm();
  const [items, setItems] = useState<Clip[]>([]);
  const [chosenType, setChosenType] = useState(''); // ProductTypeFilter
  const [hasMore, setHasMore] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [size, resize] = useSize(GALLERY_SIZE_KEY); // 0 small tiles, 1 default, 2 large tiles
  const narrow = useMediaQuery(NARROW);
  const wide = useMediaQuery(WIDE);
  const columns = narrow ? cols[0] : Math.max(1, (wide ? cols[2] : cols[1]) + 1 - size);
  const loading = useRef<string | null>(null); // the kind being read: a second click while a page loads would append it twice, while another kind's read must not stop this one
  const latest = useRef(kind); // the kind shown now: an answer for another kind is dropped
  latest.current = kind;
  const more = useRef<HTMLButtonElement>(null);

  async function load(offset: number) {
    if (loading.current === kind) return;
    loading.current = kind;
    try {
      // Only the results an Admin put here (owner, 2026-11-09): a member's other results stay in History and the Library.
      const r = await api<{ hasMore: boolean; isAdmin: boolean; clips: Clip[] }>(`/api/library?kind=${kind}&example=1${offset > 0 ? `&offset=${offset}` : ''}`);
      if (latest.current !== kind) return;
      // A result finished between two pages shifts the offset, so the next page can repeat a tile: keep each id once.
      setItems((cur) => (offset > 0 ? [...cur, ...r.clips.filter((c) => !cur.some((o) => o.id === c.id))] : r.clips));
      setHasMore(r.hasMore);
      setAdmin(r.isAdmin);
      setState('ready');
    } catch {
      if (latest.current === kind) setState('error');
    } finally {
      if (loading.current === kind) loading.current = null;
    }
  }
  useEffect(() => {
    void load(0);
  }, [kind]);
  useFreshResults(() => void load(0));
  const type = shownType(items, chosenType);
  // A chosen product type shows only the results tagged with it: the fixed samples carry no type.
  const shown = type ? items.filter((c) => c.productType === type) : items;
  const detailAt = detail === null ? -1 : shown.findIndex((c) => c.id === detail);
  // An open result that leaves the list (its type changed under the filter, or it left the tab) closes, so no other result takes its place.
  useEffect(() => {
    if (detail !== null && detailAt < 0) setDetail(null);
  }, [detail, detailAt]);
  const retry = () => (setState('loading'), reloadSamples(), load(0));
  // The next page loads as the end comes near, as the Library's does; the button stays for the keyboard and when the observer does not fire.
  useEffect(() => {
    const el = more.current;
    if (!el || !hasMore || state !== 'ready') return;
    const io = new IntersectionObserver((seen) => seen[0]?.isIntersecting && void load(items.length), { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, state, items.length]);

  // The fixed samples show at once; only the company's own outputs wait for the request.
  if (sampleTiles.length === 0) {
    if (state === 'loading' || readingFormats)
      return <TileSkeleton />;
    if (state === 'error') return <LoadError text="Không tải được kết quả của công ty." onRetry={retry} />;
    // A sample list that failed is not an empty company: say so, with a retry (the list also retries by itself).
    if (items.length === 0 && samples && samplesFailed()) return <LoadError text="Không tải được ví dụ." onRetry={retry} />;
    if (items.length === 0) return <p className="muted">{emptyText}</p>;
  }
  // The company's own results an Admin chose lead (owner, 2026-11-15: POD examples first), then the fixed samples.
  const tiles: (Clip | string)[] = type ? shown : [...items, ...sampleTiles];
  return (
    <>
      {!narrow && <SizeSlider size={size} onChange={resize} />}
      {admin && items.length > 1 && <ExampleOrder feature={feature} onSaved={() => void load(0)} />}
      <ProductTypeFilter items={items} value={type} onChange={setChosenType} />
      <div className="masonry" role="group" aria-label={label}>
        {Array.from({ length: columns }, (_, c) => (
          <ul key={c} className="masonry-col">
            {tiles.filter((_, i) => i % columns === c).map((it) =>
              typeof it === 'string' ? (
                <li key={it} className="gallery-item">
                  {video ? (
                    <a href={`/api/samples/${it}`} aria-label={`${detailed.includes(it) ? 'Xem chi tiết video mẫu' : 'Xem video mẫu'} ${sampleTiles.indexOf(it) + 1}`} onClick={(e) => (e.preventDefault(), setOpen(sampleTiles.indexOf(it)))}>
                      <Preview src={`/api/samples/${it}`} poster={`/api/samples/${it.replace(/\.mp4$/, '.jpg')}`} width={9} height={16} title="Video mẫu" onHover />
                    </a>
                  ) : (
                    // A picture opens in place as a clip does, with its details when it has a file.
                    <a href={`/api/samples/${it}`} aria-label={`${detailed.includes(it) ? 'Xem chi tiết ảnh mẫu' : 'Xem ảnh mẫu'} ${sampleTiles.indexOf(it) + 1}`} onClick={(e) => (e.preventDefault(), setOpen(sampleTiles.indexOf(it)))}>
                      <TileImg src={`/api/samples/${it}`} alt={`Ảnh mẫu ${sampleTiles.indexOf(it) + 1}`} loading="lazy" {...photoDrag(form?.result && form.photo ? (to) => form.photo!({ sample: it }, to) : undefined)} />
                    </a>
                  )}
                  {detailed.includes(it) && <SampleActions name={it} />}
                </li>
              ) : (
              <li key={it.id} className="gallery-item" style={{ aspectRatio: aspectOf(it.ratio) }}>
                {video ? (
                  <a href={`/api/assets/${it.videoAssetId}/content`} target="_blank" rel="noreferrer" aria-label={`Xem chi tiết video ${it.modelLabel}, ${it.ratio}`} onClick={(e) => (e.preventDefault(), setDetail(it.id))}>
                    <Preview src={`/api/assets/${it.videoAssetId}/content`} poster={it.posterAssetId ? thumbUrl(it.posterAssetId) : ''} width={Number(it.ratio.split(':')[0]) || 9} height={Number(it.ratio.split(':')[1]) || 16} title={`${it.modelLabel}, ${it.ratio}`} onHover />
                  </a>
                ) : (
                  <a href={`/api/assets/${it.videoAssetId}/content`} target="_blank" rel="noreferrer" aria-label={`Xem chi tiết ảnh ${it.modelLabel}, ${it.ratio}`} onClick={(e) => (e.preventDefault(), setDetail(it.id))}>
                    <TileImg src={thumbUrl(it.posterAssetId ?? it.videoAssetId)} alt={`${it.modelLabel}, ${it.ratio}`} loading="lazy" />
                  </a>
                )}
                {/* Fash's "Use this template": the page's form filled from this result's words and settings; its photos are another seller's, so the member's own stay. */}
                {reuseHref(it) && (
                  <Recreate href={reuseHref(it)!} from={refillFrom({ reuse: it.id })!} recipe className="gallery-use" label={`Dùng ví dụ này: ${it.modelLabel}, ${it.ratio}`}>
                    Dùng ví dụ này
                  </Recreate>
                )}
              </li>
              ),
            )}
          </ul>
        ))}
      </div>
      {open !== null && <SampleDetail names={sampleTiles} index={open} onIndex={setOpen} hasDetails={(n) => detailed.includes(n)} />}
      {detailAt >= 0 && <ClipDetail clips={shown} index={detailAt} admin={admin} onUse={form ? (c) => (form.recreate(refillFrom({ reuse: c.id })!, true), setDetail(null)) : undefined} onIndex={(i) => setDetail(i === null ? null : (shown[i]?.id ?? null))} onChange={(c) => setItems((cur) => cur.map((o) => (o.id === c.id ? c : o)))} />}
      {state === 'error' && sampleTiles.length > 0 && <LoadError text="Không tải được kết quả của công ty." onRetry={retry} />}
      {hasMore && (
        <button ref={more} type="button" className="gallery-more" onClick={() => void load(items.length)}>
          Tải thêm
        </button>
      )}
    </>
  );
}
