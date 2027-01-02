'use client';
import { type DragEvent, useEffect, useId, useRef, useState } from 'react';
import { resolutionVariants } from '@/lib/resolution-variants';
import { api, type Clip as LibraryClip, errorText, sendJson, thumbUrl } from '@/lib/api';
import { cardSample, DEMO_TITLE, type Example, exampleForPreset, exampleModel, examplesFor, exampleTitle, sampleSrc, splitColumns } from '@/lib/examples';
import { hdName } from '@/lib/draft-hd';
import { endFrameModel } from '@/lib/end-frame-model';
import { adjustNote } from '@/lib/video-adjust';
import { anglePrompt, CAMERA_ANGLES, MAX_ANGLES } from '@/lib/camera-angles';
import { briefRoom, sectionBody, sectionPrompt } from '@/lib/marketing';
import { PRODUCT_TYPES } from '@/lib/product-types';
import { usesLine } from '@/lib/popular';
import { PROMPT_TEMPLATES } from '@/lib/prompt-starters';
import type { PackState } from '@/lib/seasons';
import { promptTooLong } from '@/lib/prompt-limit';
import { confirmRun, sendRun, usd } from '@/lib/run-guard';
import { NARROW, useMediaQuery, WIDE } from '@/lib/use-media-query';
import { useHydrated } from '@/lib/use-hydrated';
import { useRecall } from '@/lib/use-recall';
import { useDraftState } from '@/lib/use-draft';
import { reloadSamples, samplesFailed, samplesPending, useSamples, versionedSample } from '@/lib/use-samples';
import { asExample, dropRefillQuery, exampleFrom, lostInputs, nothingNote, nothingRefilled, refillFrom, skippedNote } from '@/lib/reuse';
import { About } from './About';
import { FreeLeft } from './AllowanceBar';
import { AudioSwitch } from './AudioSwitch';
import { CameraTiles } from './CameraTiles';
import { CardMedia } from './CardMedia';
import { PhraseChoice, useChoiceLists } from './Choices';
import { confirmDialog } from './Confirm';
import { ENHANCE_NOTE, EnhanceToggle } from './EnhanceToggle';
import { Icon } from './Icon';
import { LoadError } from './LoadError';
import { ClipDetail, copyError, copySamples, EXAMPLE_USED, ExampleNote, ExampleOrder, FormNotice, GALLERY_SIZE_KEY, HISTORY_SIZE_KEY, photoImg, ProductTypeFilter, RunSummary, shownType, SizeSlider, Slot, TileSkeleton, UploadedPhotos, uploadError, uploadImages, useSize, WorkTabs } from './image-tools';
import { dropPhoto, FormContext, isPhotoDrag, type Photo, Tap, useApplier, useJobs, useRecreated } from './jobs';
import { Modal } from './Modal';
import { ModelPicker } from './ModelPicker';
import { NoPeopleNote } from './NoPeopleNote';
import { loadPending, PendingProposals, type PresetDraft, PresetForm, type PresetRow, PresetSections, type Proposal } from './PresetEditing';
import { PresetOrOwn } from './PresetOrOwn';
import { PromptComposer } from './PromptComposer';
import { PromptPreview, PromptSections, usePromptMode } from './PromptSections';
import { Preview } from './Preview';
import { Select } from './Select';
import { ShelfPicker } from './ShelfPicker';
import { StorePicker, type StoreOption } from './StorePicker';
import { Tray } from './Shell';
import { fillBlanks } from './TemplateBlanks';
import { Templates } from './Templates';
import { PageHint } from './ToolGuide';
import { VideoSettings } from './VideoSettings';

interface Model {
  id: string;
  label: string;
  isMock: boolean;
  ratios: string[];
  durationsSec: number[];
  /** The rows of its duplicate pair (one entry, migration 0078). */
  pairIds: string[];
  maxImages: number;
  /** The model's prompt limit (the API caps it at PROMPT_CEILING). */
  maxPromptChars: number;
  /** The one output resolution the stored price is for, e.g. '1080p'. */
  resolution: string | null;
  estimateUsd: string;
  /** The estimate with native audio on; null when the model cannot make audio. */
  audioEstimateUsd: string | null;
  /** The model always makes sound, so the audio switch stays on. */
  alwaysAudio: boolean;
  /** The model takes an end frame. */
  endFrame: boolean;
  /** It takes one once the form holds no audio clip: another row of its pair does. */
  endFrameWithoutClips: boolean;
  /** The longest clip in seconds that may carry an end frame; null when there is no limit. */
  endMaxSec: number | null;
  endMaxImages: number | null;
  /** The model runs from the prompt alone, with no image. */
  textOnly: boolean;
  /** The reference audio the model takes: how many clips and how many seconds in all; null when none. */
  audioClips: { max: number; seconds: number } | null;
  passRate: number | null;
  score: number;
  recommended: boolean;
  /** Added in the last 14 days. */
  isNew: boolean;
  creditUsd: string | null;
  creditShown: boolean;
  passes: number;
  total: number;
  supported: boolean;
  /** The model refuses a photo with a real person in it. */
  noPeople: boolean;
}
interface ModelsResponse {
  models: Model[];
  defaultModelId: string | null;
  /** Null outside the company workspace, which alone sees spend. */
  monthToDate: { usd: string; provisional: boolean } | null;
  remainingBudgetUsd?: string;
}
interface Image {
  id: string;
  filename: string;
  /** A company example's photo (asExample). */
  example?: boolean;
}
/** An uploaded reference audio clip and its length. */
type Clip = Image & { durationMs: number };
/** The shortest clip the jobs API takes, as on Fash. */
const MIN_CLIP_MS = 2000;
interface JobDetail {
  presetId: string | null;
  enhance?: boolean;
  audio?: string | null;
  prompt: string | null;
  ratio: string | null;
  durationSec: number | null;
  modelId: string | null;
  /** The model's label, kept once it is switched off, and whether its store is hidden now (a job's, not a sample's or a template's); how many input images the job had or the template saved (not a sample's). */
  modelLabel?: string | null;
  inputCount?: number;
  storeLost?: boolean;
  storeId: string | null;
  /** A sample's details file names its photos as samples (`?example=`); a job or a template has uploaded images. */
  images: (Image | { sample: string })[];
  /** The end frame and reference audio a job or a template still has; a sample has none. */
  endFrame?: Image | null;
  clips?: Clip[];
  /** The prompt's sections a job or a template kept, and how a template's prompt was written. */
  hookText?: string | null;
  ending?: string | null;
  promptMode?: 'sections' | 'free' | null;
}

/** A sample clip's details file (`example-<n>.json` beside the clip): what the reference site's Example dialog shows, read as a refill too. */
interface SampleDetails {
  presetId: string | null;
  modelId: string | null;
  resolution?: string | null;
  prompt: string | null;
  images: { sample: string }[];
  aspect: string | null;
  /** The form's ratio (one it offers); `aspect` is the sample's own shape. */
  ratio: string;
  durationSec: number | null;
  date: string;
}

const fmtDate = (day: string) => new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day));

type Tab = 'create' | 'history' | 'examples' | 'about';
const TAB_LABEL: Record<Tab, string> = { create: 'Tạo', history: 'Lịch sử', examples: 'Ví dụ', about: 'Giới thiệu' };
const RATIO_LABEL: Record<string, string> = { '9:16': '9:16 (dọc)', '1:1': '1:1 (vuông)', '16:9': '16:9 (ngang)', '4:3': '4:3 (ngang)', '3:4': '3:4 (dọc)', '21:9': '21:9 (siêu ngang)', auto: 'Tự động (theo ảnh)' };
const MAX_IMAGES = 9;
const ratePct = (m: Model) => (m.passRate === null ? undefined : `${Math.round(m.passRate * 100)}% (${m.passes}/${m.total})`);

/** `preset` and `model` pre-select the choices Explore links to; an unknown or switched-off one falls back to the default. */
/** Where a stop already has its own error, next to its field: Run points to that message instead of repeating it. */
export type RunStopField = 'images' | 'clips' | 'end' | 'prompt';

/**
 * The first thing that stops Run on Create Video, in the order the form is filled (as on Try On and Create Image, after InvokeAI's "why it cannot run"), with `near`
 * set when that message is already shown next to its field; null when it can go.
 */
export function runReason(f: {
  loading: boolean;
  modelsLoaded: boolean;
  /** Whether the model list, and so the price, answers what the form asks now. */
  priced: 'ready' | 'loading' | 'failed';
  chosen: { supported: boolean; maxImages: number; endMaxSec?: number | null; endMaxImages?: number | null } | undefined;
  images: number;
  wordsOnly: boolean;
  preset: boolean;
  tooMany: boolean;
  clipsOver: boolean;
  takes: { max: number; seconds: number } | null | undefined;
  endOver: boolean;
  endImagesOver: boolean;
  promptOk: boolean;
  tooLong: string | null;
}): { text: string; near?: RunStopField } | null {
  const say = (text: string, near?: RunStopField) => ({ text, ...(near && { near }) });
  if (f.loading) return say('Đang tải cài đặt đã dùng...');
  if (f.priced === 'failed') return say('Không tải được danh sách mô hình.');
  if (!f.chosen) return say(f.modelsLoaded ? 'Chọn một mô hình.' : 'Đang tải danh sách mô hình...');
  if (f.images === 0 && !(f.wordsOnly && !f.preset)) return say(f.wordsOnly ? 'Mẫu cần ít nhất 1 ảnh sản phẩm. Bỏ chọn mẫu để tạo video chỉ từ mô tả.' : 'Tải lên ít nhất 1 ảnh sản phẩm.');
  if (!f.chosen.supported) return say('Mô hình này không tạo được clip với tỉ lệ, thời lượng hoặc đầu vào đang chọn. Hãy đổi lựa chọn hoặc chọn mô hình khác.');
  if (f.tooMany) return say(`Mô hình này nhận tối đa ${f.chosen.maxImages} ảnh.`, 'images');
  if (f.clipsOver && f.takes) return say(`Mô hình này nhận tối đa ${f.takes.max} tệp âm thanh, tổng ${f.takes.seconds} giây.`, 'clips');
  if (f.endOver) return say(`Mô hình này chỉ nhận khung hình cuối cho clip tối đa ${f.chosen.endMaxSec} giây.`, 'end');
  if (f.endImagesOver) return say(`Mô hình này chỉ nhận khung hình cuối khi có tối đa ${f.chosen.endMaxImages} ảnh. Bỏ bớt ảnh hoặc bỏ khung hình cuối.`, 'end');
  if (!f.promptOk) return f.tooLong ? say(f.tooLong, 'prompt') : say('Viết mô tả cho video, hoặc chọn một mẫu.');
  if (f.priced === 'loading') return say('Đang tải danh sách mô hình...');
  return null;
}

export function CreateForm({ reuse, preset, model, image, end, seedPrompt, packs }: { reuse?: string; preset?: string; model?: string; image?: string; end?: string; seedPrompt?: string; packs?: PackState }) {
  const { refresh, notify, loading } = useJobs();
  const recreated = useRecreated();
  const hydrated = useHydrated();
  const [images, setImages] = useState<Image[]>([]);
  const [endFrame, setEndFrame] = useState<Image | null>(null); // the image the clip ends on, as Fash's End frame; sent only on a model that takes one
  const beforeLoop = useRef<Image | null>(null); // the end frame the loop shortcut replaced, given back when the loop is turned off
  const [presets, setPresets] = useState<PresetRow[] | null>(null); // the enabled presets, which a Run may use
  // A template editor's view of the picker: every preset, switched-off ones too, with what the edit form shows; null for a member.
  const [editable, setEditable] = useState<PresetRow[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [canPropose, setCanPropose] = useState(false); // proposals to the shared catalog are the company workspace's only
  const [draft, setDraft] = useState<PresetDraft | null>(null);
  const [pending, setPending] = useState<{ list: Proposal[]; count: number } | null>(null); // the proposals waiting for an editor
  const [reviewing, setReviewing] = useState(false);
  const [presetId, setPresetId] = useState(''); // '' means a free prompt
  const [angles, setAngles] = useState<string[]>([]); // Nhiều góc máy: the picked angle ids, one clip each; own-prompt mode only
  const [enhance, setEnhance] = useState(true); // on by default, as on Fash; it rewrites a free prompt only
  const [audio, setAudio] = useState(true); // native audio, on by default as on Fash, on a model that can make it
  // The words survive a reload, unless a link or template fills the form (the hook and the ending are not kept).
  const refilled = reuse !== undefined || seedPrompt !== undefined || image !== undefined;
  const [prompt, setPrompt, clearBodyDraft] = useDraftState('video.body', refilled); // ② Body of a sectioned prompt
  // The other sections and the free writing box, which keeps its own words: switching back to the sections finds them as they were.
  const [hookText, setHookText] = useState('');
  const [ending, setEnding] = useState('');
  const [freeText, setFreeText, clearFreeDraft] = useDraftState('video.free', refilled, seedPrompt ?? '');
  const [mode, setMode] = usePromptMode('video', seedPrompt ? 'free' : undefined);
  const sec = mode === 'sections';
  const choices = useChoiceLists();
  const [ratio, setRatio] = useState('9:16');
  const [durationSec, setDurationSec] = useState(8);
  const [modelId, setModelId] = useState(model ?? '');
  const modelRef = useRef(modelId); // the latest choice, for the models fetch that outlives the render it started in
  modelRef.current = modelId;
  /** Said when the form changed a setting itself; it shows only while the form still has the values it set. */
  const [adjusted, setAdjusted] = useState<{ text: string; ratio: string; durationSec: number; modelId?: string } | null>(null);
  const wanted = useRef(model); // the Explore choice, honoured once: the form takes its ratio and duration rather than dropping it
  const endWanted = useRef(end !== undefined); // the two pictures from History: once the models are listed with the end frame, the form moves to one that takes it
  const left = useRef<{ modelLabel: string | null; lost: number; store: boolean } | null>(null); // what a refill left out; the models fetch that follows tells it with the model, once
  const [storeId, setStoreId] = useState('');
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [listed, setListed] = useState<{ query: string; ok: boolean } | null>(null); // the last answered models request; `models` keeps the list before it when that failed
  const [ready, setReady] = useState(!reuse);
  const [source, setSource] = useState<{ from: string; recipe?: boolean } | null>(reuse ? { from: reuse } : null); // what the form refills from; Recreate sets a new one in place. `recipe`: a company example, which fills everything but the store
  const firstSource = useRef(source); // Làm bản HD (`?reuse=` with `?model=`): only the link's own refill takes the HD model; a later in-place Dùng lại keeps its clip's model
  const [refetch, setRefetch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const narrow = useMediaQuery(NARROW);
  const wide = useMediaQuery(WIDE);
  const [gallerySize, resizeGallery] = useSize(GALLERY_SIZE_KEY); // examples: 0 small tiles, 1 default, 2 large tiles
  const [historySize, resizeHistory] = useSize(HISTORY_SIZE_KEY, 1, 1); // history: 0 two columns, 1 one
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const promptId = useId();
  const reasonId = useId();
  const fieldIds: Record<RunStopField, string> = { images: useId(), clips: useId(), end: useId(), prompt: useId() };
  const clipsId = useId();
  const anglesId = useId();
  const modelTrigger = useId();
  const clipInput = useRef<HTMLInputElement>(null);
  const [clips, setClips] = useState<Clip[]>([]); // reference audio, sent only on a model that takes it
  const [tab, setTab] = useState<Tab | null>(null); // null: the default for the width (Create below 1024 px, else Examples)
  const opening: Tab = 'examples'; // owner, 2026-11-09: beside the form a page opens on Examples, History is one click away
  const [picking, setPicking] = useState(false);
  const [detail, setDetail] = useState<Example | null>(null);
  const [details, setDetails] = useState<SampleDetails | null>(null);
  const [tileDetails, setTileDetails] = useState<Record<string, SampleDetails>>({});
  const askedDetails = useRef(new Set<string>());
  // The results an Admin put on the Examples tab (owner, 2026-11-15: POD examples), shown before the fixed samples and filtered by product type.
  const [curated, setCurated] = useState<{ clips: LibraryClip[]; admin: boolean; failed: boolean; loaded: boolean }>({ clips: [], admin: false, failed: false, loaded: false });
  const [curatedId, setCuratedId] = useState<string | null>(null); // the id of one open in place, as on the other Examples tabs
  const [chosenType, setChosenType] = useState(''); // ProductTypeFilter
  const [curatedTry, setCuratedTry] = useState(0);
  // The member's last model and settings, unless a refill or an Explore link opens the page. The model is honoured once, as Explore's is.
  const recall = useRecall(
    'video',
    (s) => {
      wanted.current = s.modelId;
      setModelId(s.modelId);
      if (s.ratio) setRatio(s.ratio);
      if (s.durationSec) setDurationSec(s.durationSec);
      if (s.audio !== null) setAudio(s.audio);
      if (s.enhance !== null) setEnhance(s.enhance);
      if (s.storeId) setStoreId(s.storeId);
    },
    { skip: reuse !== undefined || preset !== undefined || model !== undefined },
  );

  useEffect(() => {
    api<{ stores: StoreOption[] }>('/api/stores').then((r) => setStores(r.stores), () => setError('Không tải được danh sách cửa hàng.'));
  }, []);

  async function togglePin(id: string) {
    try {
      const r = await api<{ pinned: boolean }>(`/api/stores/${id}/pin`, { method: 'PUT' });
      setStores((xs) => xs.map((s) => (s.id === id ? { ...s, pinned: r.pinned, mine: r.pinned || !!s.assigned } : s)));
    } catch {
      /* a failed pin leaves the list as it was */
    }
  }

  /** Takes a GET /api/presets answer: the enabled presets to pick from and, for a template editor, all of them. */
  const takePresets = (r: { presets: PresetRow[]; canEdit: boolean; canPropose?: boolean }) => {
    const enabled = r.presets.filter((p) => p.enabled !== false);
    setPresets(enabled);
    setEditable(r.canEdit ? r.presets : null);
    setCanEdit(r.canEdit);
    setCanPropose(r.canPropose === true);
    return enabled;
  };
  // The enabled presets the Admin set up; as on the live form, it starts on a free prompt unless Explore links to a preset.
  useEffect(() => {
    let stale = false; // a superseded answer would put the preset back over the member's pick
    api<{ presets: PresetRow[]; canEdit: boolean }>('/api/presets').then(
      (r) => {
        if (stale) return;
        const enabled = takePresets(r);
        if (!reuse) setPresetId(enabled.find((p) => p.id === preset)?.id ?? '');
      },
      () => {
        if (stale) return;
        setPresets([]);
        setError('Không tải được danh sách mẫu chuyển động.');
      },
    );
    return () => {
      stale = true;
    };
  }, [reuse, preset]);

  /** After an edit or a decision in the picker: the presets again; a pick that was switched off falls back to the free prompt. */
  const refreshPresets = () =>
    api<{ presets: PresetRow[]; canEdit: boolean }>('/api/presets').then(
      (r) => {
        const enabled = takePresets(r);
        setPresetId((cur) => (cur === '' || enabled.some((p) => p.id === cur) ? cur : ''));
      },
      () => setError('Không tải được danh sách mẫu chuyển động.'),
    );
  // An editor sees how many proposals wait each time the picker opens.
  useEffect(() => {
    if (!picking || !canEdit) return;
    let stale = false;
    loadPending().then(
      (p) => !stale && setPending(p),
      () => !stale && setPending({ list: [], count: 0 }),
    );
    return () => {
      stale = true;
    };
  }, [picking, canEdit]);

  // A picture from History (Fash's Generate Video): it becomes the first image, the rest of the form stays at its defaults. With `end` (two pictures picked there) the second is the end frame.
  useEffect(() => {
    if (!image) return;
    let stale = false;
    // The end frame loads on its own: a lost one leaves the start image.
    const endLoaded = end ? photoImg({ asset: end }).catch(() => undefined) : Promise.resolve(null);
    Promise.all([photoImg({ asset: image }), endLoaded])
      .then(([img, endImg]) => {
        if (stale) return;
        setImages([img]);
        setEndFrame(endImg ?? null); // an end frame that was one of the images it replaces would be refused without them
        if (endImg === undefined) setError('Không tìm thấy ảnh khung hình cuối, video sẽ chỉ bắt đầu từ ảnh đầu.');
      })
      .catch(() => setError('Không tìm thấy ảnh để tạo video.'));
    return () => {
      stale = true;
    };
  }, [image, end]);

  // Reuse: fill the form from the source clip; everything stays editable. A preset switched off since falls back to its prompt as a free prompt.
  useEffect(() => {
    if (!source || !presets) return;
    const reuse = source.from;
    let stale = false; // a refill superseded (another link, or a re-run effect) must not fill or upload
    api<JobDetail>(reuse)
      .then(async (loaded) => {
        if (stale) return;
        const j = await fillBlanks(reuse, loaded);
        if (stale) return; // superseded while the member filled the blanks
        const hd = source === firstSource.current ? model || undefined : undefined;
        if (!j) return dropRefillQuery(); // cancelled: the form stays as it is
        if (nothingRefilled({ ...j, prompt: j.prompt ?? j.hookText ?? j.ending })) {
          notify(nothingNote(lostInputs(j), reuse)); // nothing to bring back: the form stays as it is
          return dropRefillQuery();
        }
        const preset = presets.some((p) => p.id === j.presetId) ? j.presetId : null;
        // A sample's photos become this member's inputs first, copied on the server.
        const samples = j.images.flatMap((i) => ('sample' in i ? [i.sample] : []));
        const images = samples.length > 0 ? await copySamples(samples) : (j.images as Image[]);
        if (stale) return; // superseded while the photos were copied
        setImages(source.recipe ? asExample(images) : images);
        // Sent only on a model that takes them, as when picked by hand.
        setEndFrame(j.endFrame ?? null);
        beforeLoop.current = null;
        setClips(j.clips ?? []);
        setPresetId(preset ?? '');
        if (!preset) {
          // A prompt made of sections refills them; a template keeps the way it was written; else the words go where the member writes now.
          const body = j.hookText || j.ending ? sectionBody(j.prompt ?? '', j.hookText, j.ending) : null;
          const next = j.promptMode ?? (body !== null ? 'sections' : mode);
          if (next !== mode) setMode(next);
          if (next === 'free') setFreeText(j.prompt ?? '');
          else (setPrompt(body ?? j.prompt ?? ''), setHookText(body !== null ? (j.hookText ?? '') : ''), setEnding(body !== null ? (j.ending ?? '') : ''));
        }
        setEnhance(j.presetId === null ? (j.enhance ?? true) : true); // a preset job never had Enhance, so the default stays
        setAudio(j.audio === 'on'); // a clip from before the switch was silent
        // A saved template may leave these out; the form's defaults stay.
        if (j.ratio) setRatio(j.ratio);
        if (j.durationSec) setDurationSec(j.durationSec);
        const pick = hd ?? j.modelId; // Làm bản HD: the clip's inputs on its HD sibling
        if (pick) setModelId(pick);
        if (source.recipe) {
          setRefetch((n) => n + 1); // the photo count may not change, so the picker reloads to map a pair's twin id onto its entry
          notify(`${EXAMPLE_USED} Cửa hàng của bạn được giữ nguyên.`); // a company example's store is not the member's
        } else {
          setStoreId(j.storeId ?? '');
          recreated(reuse);
          left.current = { modelLabel: (hd && hdName(hd)) || j.modelLabel || null, lost: lostInputs(j), store: j.storeLost === true };
          setRefetch((n) => n + 1); // the counts may not change, so the list is asked again to say what was left out
        }
        dropRefillQuery();
      })
      .catch((e) => setError(copyError(e, 'Không tìm thấy clip để dùng lại.')))
      .finally(() => setReady(true))
      .finally(loading(source.recipe ? 'Đang tải mẫu...' : 'Đang tải ảnh...'));
    return () => {
      stale = true;
    };
  }, [source, presets === null]); // once the presets are known: a reload after an edit in the picker must not refill the form again

  // What the job sends besides the images (endAssetId and audioAssetIds below send them only with an image).
  const withEnd = endFrame !== null && images.length > 0;
  const clipCount = images.length > 0 ? clips.length : 0;
  // Auto follows the input image, so it is offered only with one (the models API and the jobs API refuse it otherwise).
  useEffect(() => {
    if (ratio === 'auto' && images.length === 0) setRatio('9:16');
  }, [ratio, images.length]);
  // The images, an end frame or audio clips may move a duplicate pair onto its fal row (servingRow), and some models bill them, so the list is priced with them.
  const query = `ratio=${encodeURIComponent(ratio)}&durationSec=${durationSec}${images.length > 0 ? `&imageIds=${images.map((i) => i.id).join(',')}&images=${images.length}` : ''}${withEnd ? '&endFrame=1' : ''}${clipCount > 0 ? `&audioClips=${clipCount}` : ''}`;
  const priced = listed?.query !== query ? 'loading' : listed.ok ? 'ready' : 'failed';
  // The picker follows the ratio and duration; the chosen model stays while it supports them, else the server's default takes over.
  useEffect(() => {
    if (!ready || !recall.answered) return;
    let stale = false;
    api<ModelsResponse>(`/api/models?feature=video&${query}`).then(
      (r) => {
        if (stale) return;
        setModels(r);
        setListed({ query, ok: true });
        // A job made on a pair's twin reuses the pair's entry.
        const want = r.models.find((m) => m.id === wanted.current || (wanted.current !== undefined && m.pairIds.includes(wanted.current)));
        wanted.current = undefined;
        if (want && !want.supported && want.ratios.length > 0 && want.durationsSec.length > 0) {
          const to = { ratio: want.ratios.includes(ratio) ? ratio : want.ratios[0]!, durationSec: want.durationsSec.includes(durationSec) ? durationSec : want.durationsSec[0]! };
          if (to.ratio !== ratio) setRatio(to.ratio);
          if (to.durationSec !== durationSec) setDurationSec(to.durationSec);
          const text = adjustNote({ ...(to.ratio !== ratio && { ratio: { from: ratio, to: to.ratio } }), ...(to.durationSec !== durationSec && { durationSec: { from: durationSec, to: to.durationSec } }) });
          if (text) setAdjusted({ ...to, text });
          return; // the next fetch, for the new ratio and duration, keeps the model
        }
        const cur = modelRef.current;
        const kept = r.models.find((m) => (m.id === cur || m.pairIds.includes(cur)) && m.supported);
        // From History's two pictures, the end frame needs a model that takes it: the chosen (else the default) one if it does, else the best one the picker would let the member pick.
        const needEnd = endWanted.current && withEnd;
        if (withEnd) endWanted.current = false;
        const base = kept?.id ?? r.defaultModelId ?? '';
        const endModel = needEnd ? endFrameModel(r.models, base, audio) : undefined;
        const next = endModel?.id ?? base;
        const out = left.current;
        left.current = null;
        // A model the list lacks altogether is switched off or hidden (one that does not take the ratio or duration is in the list, as unsupported).
        const gone = out !== null && cur !== '' && !r.models.some((m) => m.id === cur || m.pairIds.includes(cur));
        setModelId(next);
        const options = r.models.flatMap((m) => m.durationsSec);
        const toDuration = options.length > 0 && !options.includes(durationSec) ? Math.min(...options) : durationSec;
        if (toDuration !== durationSec) setDurationSec(toDuration);
        const nextLabel = r.models.find((m) => m.id === next)?.label;
        const note = [
          out && skippedNote(images.length, { lost: out.lost, store: out.store, ...(gone && { model: { label: out.modelLabel, instead: nextLabel ?? null } }) }),
          endModel && base !== '' && endModel.id !== base && `Đã chuyển sang ${endModel.label} vì mô hình trước không nhận khung hình cuối.`,
          needEnd && !endModel && 'Hiện chưa có mô hình nào nhận khung hình cuối cho bạn, nên ảnh thứ hai chưa được dùng.',
          adjustNote({ ...(toDuration !== durationSec && { durationSec: { from: durationSec, to: toDuration } }), ...(cur !== '' && !kept && !gone && nextLabel && { model: { label: nextLabel, ratio, durationSec } }) }),
        ]
          .filter(Boolean)
          .join(' ');
        if (note) setAdjusted({ ratio, durationSec: toDuration, modelId: next, text: note });
      },
      () => !stale && setListed({ query, ok: false }),
    );
    return () => {
      stale = true;
    };
  }, [ready, recall.answered, query, refetch]);

  const chosen = models?.models.find((m) => m.id === modelId);
  const audioOn = (audio || chosen?.alwaysAudio === true) && chosen?.audioEstimateUsd != null;
  const endAssetId = chosen?.endFrame && images.length > 0 ? endFrame?.id : undefined;
  // As on Fash, a model with a text twin runs from the prompt alone; a preset moves the product in an image, so it needs one.
  const wordsOnly = images.length === 0 && chosen?.textOnly === true;
  const takes = chosen?.audioClips;
  const audioAssetIds = takes && images.length > 0 && clips.length > 0 ? clips.map((c) => c.id).join(',') : undefined;
  const clipsOver = takes != null && (clips.length > takes.max || clips.reduce((s, c) => s + c.durationMs, 0) > takes.seconds * 1000);
  // The options follow the chosen model; before one is chosen, every model's options show.
  const durations = [...new Set(chosen ? chosen.durationsSec : (models?.models.flatMap((m) => m.durationsSec) ?? [durationSec]))].sort((a, b) => a - b);
  const ratios = chosen ? chosen.ratios : (models?.models.flatMap((m) => m.ratios) ?? [ratio]);
  const tooMany = chosen !== undefined && images.length > chosen.maxImages;
  // The resolutions of one model are rows of their own (id, id-480p, id-1080p, as the models API lists them; lib/resolution-variants.ts), so the Resolution box switches between those that serve this ratio and length.
  const resolutions = chosen ? resolutionVariants(models?.models ?? [], chosen) : [];
  const endOver = endAssetId !== undefined && chosen?.endMaxSec != null && durationSec > chosen.endMaxSec;
  const endImagesOver = endAssetId !== undefined && chosen?.endMaxImages != null && images.length > chosen.endMaxImages;
  // The upload limit follows the chosen model (REA-video V02); the server caps every model at MAX_IMAGES.
  const maxImages = Math.min(MAX_IMAGES, chosen?.maxImages ?? MAX_IMAGES);
  /** What Run sends as the free prompt: the sections composed (the body as typed while the hook and the ending are empty), or the free writing box. */
  const typed = (sec ? hookText + prompt + ending : freeText).trim() !== ''; // words in the form, which a preset keeps but does not send
  const composed = sec ? sectionPrompt({ hook: hookText, body: prompt, ending }) : freeText;
  /** What the body may take: the model's limit less the hook and the ending around it. */
  const room = chosen && (sec ? briefRoom((b) => sectionPrompt({ hook: hookText, body: b, ending }), chosen.maxPromptChars) : chosen.maxPromptChars);
  const line = (text: string) => text.replace(/\s+/g, ' ').trim();
  const sections = { ...(sec && line(hookText) && { hookText: line(hookText) }), ...(sec && line(ending) && { ending: line(ending) }) };
  /** The angles Run makes a clip for, in the list's order; a preset has none. */
  const picked = presetId === '' ? CAMERA_ANGLES.filter((a) => angles.includes(a.id)) : [];
  /** What Run sends: the composed prompt, or one prompt per picked angle. */
  const sent = picked.length > 0 ? picked.map((a) => anglePrompt(composed, a)) : [composed];
  const n = sent.length;
  const unit = chosen && (audioOn ? chosen.audioEstimateUsd : chosen.estimateUsd);
  const total = unit == null ? undefined : (Number(unit) * n).toFixed(unit.split('.')[1]?.length ?? 2);
  /** Why an angle cannot be added: the cap, or the model's prompt limit once its sentence is on. A picked angle stays open so it can be taken off. */
  const lockedWhy = (a: (typeof CAMERA_ANGLES)[number]) => (angles.includes(a.id) ? null : angles.length >= MAX_ANGLES ? `Tối đa ${MAX_ANGLES} góc máy.` : chosen && composed.trim() && anglePrompt(composed, a).trim().length > chosen.maxPromptChars ? `Mô tả đã dài, thêm góc này sẽ vượt giới hạn ${chosen.maxPromptChars} ký tự của mô hình.` : null);
  const lockedNotes = [...new Set(CAMERA_ANGLES.map(lockedWhy).filter((w) => w !== null))];
  const tooLong = presetId === '' ? promptTooLong(chosen, Math.max(...sent.map((p) => p.trim().length))) : null;
  const promptOk = presetId !== '' || (composed.trim() !== '' && tooLong === null);
  const reason = runReason({ loading: !ready || !recall.answered, modelsLoaded: models !== null, priced, chosen, images: images.length, wordsOnly, preset: presetId !== '', tooMany, clipsOver, takes, endOver, endImagesOver, promptOk, tooLong });
  const canRun = reason === null && !busy;

  async function upload(files: File[]) {
    if (files.length === 0) return;
    setError('');
    if (images.length + files.length > maxImages) return setError(`Tối đa ${maxImages} ảnh.`);
    setBusy(true);
    try {
      const assets = (await uploadImages(files, 'image', storeId, 'video').finally(loading('Đang tải lên…'))) as Image[];
      setImages((cur) => [...cur, ...assets]);
    } catch (e) {
      setError(uploadError(e));
    } finally {
      setBusy(false);
    }
  }

  /** Reference audio: MP3 or WAV clips, each at least 2 s, up to the model's count; the total length is checked against the model before Run. */
  async function addClips(files: File[]) {
    if (!takes || files.length === 0) return;
    setError('');
    if (clips.length + files.length > takes.max) return setError(`Tối đa ${takes.max} tệp âm thanh.`);
    setBusy(true);
    try {
      const added = (await uploadImages(files, 'audio').finally(loading('Đang tải lên…'))) as Clip[]; // the assets API answers every upload with its length
      if (added.some((c) => c.durationMs < MIN_CLIP_MS)) setError('Mỗi tệp âm thanh phải dài ít nhất 2 giây.');
      setClips((cur) => [...cur, ...added.filter((c) => c.durationMs >= MIN_CLIP_MS)]);
    } catch (e) {
      setError(uploadError(e, 'audio'));
    } finally {
      setBusy(false);
    }
  }

  /** One job per picked angle, sent one after another (the API takes one job per POST); the first refusal stops the rest and says how many went. */
  async function run() {
    if (!(await (n > 1 ? confirmDialog({ title: `Tạo ${n} clip, mỗi góc máy một clip, tổng ${usd(total ?? 0)}?`, confirmLabel: 'Tiếp tục' }) : confirmRun(unit)))) return;
    setBusy(true);
    setError('');
    setNotice('');
    let started = 0;
    const batch = n > 1 ? crypto.randomUUID() : undefined; // one id on the angles' clips, by which the week's Run count (lib/popular.ts) counts them once
    try {
      for (; started < n; started++) {
        const body = { assetIds: images.map((i) => i.id), modelId, ...(presetId ? { presetId } : { prompt: sent[started], enhance }), ratio, durationSec, storeId: storeId || null, params: { audio: audioOn ? 'on' : 'off', ...(batch && { batch }), ...(endAssetId && { endAssetId }), ...(audioAssetIds && { audioAssetIds }), ...(!presetId && sections) } };
        // The first clip of a batch stands for it: a batch the same as the last one asks before anything is sent.
        if (started > 0) await api('/api/jobs', sendJson('POST', body));
        else if (!(await sendRun(body))) return;
      }
      clearBodyDraft();
      clearFreeDraft();
      setNotice(n > 1 ? `Đã gửi ${n} clip, mỗi góc máy một clip. Theo dõi trong tab "Lịch sử".` : 'Đã gửi lượt tạo. Theo dõi trong tab "Lịch sử".');
      setRefetch((n) => n + 1);
      if (!narrow) setTab('history'); // beside the form, the new job shows in History
      await refresh();
    } catch (e) {
      setError(`${errorText(e, 'Không gửi được lượt tạo, hãy thử lại.')}${started > 0 ? ` Đã gửi ${started}/${n} clip.` : ''}`);
      if (started > 0) {
        setRefetch((c) => c + 1);
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  // Below 1024 px the form is one tab among Create / History / Examples / About; beside it, the tabs are History / Examples / About.
  const tabs: Tab[] = narrow ? ['create', 'history', 'examples', 'about'] : ['history', 'examples', 'about'];
  const shown: Tab = narrow ? (tab ?? 'create') : tab === null || tab === 'create' ? opening : tab;
  const current = presets?.find((p) => p.id === presetId);
  const have = useSamples();
  const media = (path: string) => sampleSrc(have, path);
  /** A preset's loop: its own `preset-<id>` sample (`preset-general` for the free prompt), else the sample clip that stands for it. */
  const presetMedia = (id: string) => {
    const ex = exampleForPreset(id, have);
    const own = cardSample(have, `preset-${id || 'general'}`, ex ? media(ex.poster) : null);
    // An editor replaces these in the picker: the versioned URL shows the new file at once.
    const fresh = (src: string | null) => (src?.startsWith('/api/samples/preset-') ? versionedSample(src) : src);
    return { video: fresh(own.video) ?? (ex ? media(ex.src) : null), poster: fresh(own.poster), ex };
  };
  const banner = presetMedia(presetId);
  const free = presetMedia('');
  const examples = examplesFor(have);
  // Each tile is named from its clip's details file, read once when the Examples tab opens.
  useEffect(() => {
    if (shown !== 'examples') return;
    for (const { id } of examplesFor(have)) {
      if (!have.has(`${id}.json`) || askedDetails.current.has(id)) continue;
      askedDetails.current.add(id);
      api<SampleDetails>(`/api/samples/${id}.json`).then(
        (d) => setTileDetails((t) => ({ ...t, [id]: d })),
        () => undefined, // the tile keeps its own name
      );
    }
  }, [shown, have]);
  useEffect(() => {
    if (shown !== 'examples') return;
    let stale = false;
    (async () => {
      const clips: LibraryClip[] = [];
      let admin = false;
      for (let offset = 0, more = true; more && !stale; ) {
        const r = await api<{ hasMore: boolean; isAdmin: boolean; clips: LibraryClip[] }>(`/api/library?kind=video&example=1&offset=${offset}`);
        offset += r.clips.length;
        clips.push(...r.clips.filter((c) => !clips.some((o) => o.id === c.id))); // one put there between two pages repeats a tile
        more = r.hasMore && r.clips.length > 0; // an empty page ends the loop whatever hasMore says
        admin = r.isAdmin;
      }
      if (!stale) setCurated({ clips, admin, failed: false, loaded: true });
    })().catch(() => !stale && setCurated((c) => ({ ...c, failed: true })));
    return () => {
      stale = true;
    };
  }, [shown, curatedTry]);
  const type = shownType(curated.clips, chosenType);
  const shownCurated = type ? curated.clips.filter((c) => c.productType === type) : curated.clips;
  const curatedAt = curatedId === null ? -1 : shownCurated.findIndex((c) => c.id === curatedId);
  // An open result that leaves the list (its type changed under the filter, or it left the tab) closes, so no other result takes its place.
  useEffect(() => {
    if (curatedId !== null && curatedAt < 0) setCuratedId(null);
  }, [curatedId, curatedAt]);
  // A chosen product type shows only the results tagged with it: the fixed samples carry no type. Without the sample list the fixed tiles
  // would be the built-in test patterns (colour bars, 2026-11-14), so they stay out and the panel says the list failed.
  const tiles = [...shownCurated.map((clip) => ({ clip, width: Number(clip.ratio.split(':')[0]) || 9, height: Number(clip.ratio.split(':')[1]) || 16 })), ...(type || samplesFailed() ? [] : examples)];
  const titleOf = (ex: Example) => exampleTitle(ex, tileDetails[ex.id], presets);
  const detailAt = detail ? examples.findIndex((e) => e.id === detail.id) : -1;
  // As on Fash, a sample with a details file shows its own prompt, input photos, settings and date, and Dùng lại refills the form from it.
  const detailed = detail !== null && have.has(`${detail.id}.json`) ? detail.id : null;
  useEffect(() => {
    setDetails(null);
    if (!detailed) return;
    let stale = false;
    api<SampleDetails>(`/api/samples/${detailed}.json`).then(
      (d) => !stale && setDetails(d),
      () => undefined, // the dialog keeps the clip's own facts
    );
    return () => {
      stale = true;
    };
  }, [detailed]);
  const detailPreset = details?.presetId ? presets?.find((p) => p.id === details.presetId) : undefined;
  const detailModel = details?.modelId ? models?.models.find((m) => m.id === details.modelId)?.label : undefined;
  const prevStep = useRef<HTMLButtonElement>(null);
  const nextStep = useRef<HTMLButtonElement>(null);

  // A photo dragged from History goes through the page's own put (a click's); a full box is no target.
  const photoRoom = hydrated && images.length < maxImages;
  function onDragOver(e: DragEvent) {
    if (isPhotoDrag(e) && !photoRoom) return;
    e.preventDefault();
    setDragOver(true);
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (isPhotoDrag(e)) return photoRoom && dropPhoto('input');
    if (hydrated) void upload([...e.dataTransfer.files]);
  }
  /** Fills the form from a sample; nothing is submitted. A sample whose look has no matching form ratio leaves the ratio alone. */
  const apply = useApplier((s) => {
    recall.touch();
    if (s.ratio) setRatio(s.ratio);
    if (s.durationSec) setDurationSec(s.durationSec);
  });
  /** A detail's model (its name, or its resolution, which the model fixes) on the form, as Fash's Recreate picks it. Both show only for a model the picker lists. */
  function pickModel(id: string, said: string) {
    recall.touch();
    wanted.current = id;
    setModelId(id);
    setRefetch((n) => n + 1);
    notify(said);
  }
  /** A detail's photo as one more reference image, as Fash's "Reference image added". */
  async function take(p: Photo) {
    if (images.length >= maxImages) return notify(`Tối đa ${maxImages} ảnh`);
    setError('');
    try {
      const img = await photoImg(p).finally(loading('Đang tải ảnh...'));
      setImages((cur) => (cur.length < maxImages ? [...cur, img] : cur));
      notify('Đã thêm ảnh tham chiếu');
    } catch (e) {
      setError(copyError(e, 'Không tải lên được ảnh.'));
    }
  }
  /** A detail's words as the free prompt (a preset has none of its own text); in sections, the body, with the hook and the ending emptied so Run sends them as they are. */
  function copyPrompt(text: string) {
    setPresetId('');
    if (sec) (setPrompt(text), setHookText(''), setEnding(''));
    else setFreeText(text);
    notify('Đã chép mô tả');
  }
  /** Free writing starts from what the sections would send, unless the free box already holds words of its own (a round trip keeps them). */
  function switchMode(next: typeof mode) {
    if (next === 'free' && !freeText.trim()) setFreeText(composed);
    setMode(next);
  }
  /** Fash's Recreate: the form refills in place; on a narrow screen the form is its own tab, so it opens. */
  function recreate(from: string) {
    recall.touch();
    setSource({ from });
    if (narrow) setTab('create');
  }

  /** A company example on the form, its photos marked as the example's (asExample); its store is not the member's, so the member's stays. */
  function applyRecipe(id: string) {
    recall.touch();
    setSource({ from: refillFrom({ reuse: id })!, recipe: true });
    setCuratedId(null);
    if (narrow) setTab('create');
  }

  function fillFromExample(ex: Example) {
    recall.touch();
    if (presets?.some((p) => p.id === ex.presetId)) setPresetId(ex.presetId);
    if (ex.ratio) setRatio(ex.ratio);
    setDurationSec(ex.durationSec);
    setDetail(null);
    setPicking(false);
    if (narrow) setTab('create');
  }

  // ② Body of the sections, the one box of free writing, and the read-only box of a preset.
  const body = (
    <PromptComposer
      id={promptId}
      label="Mô tả chuyển động"
      feature="video"
      value={sec ? prompt : freeText}
      onChange={sec ? setPrompt : setFreeText}
      maxLength={room}
      refs={chosen ? images.slice(0, maxImages) : undefined}
      onRun={() => (canRun ? void run() : (reason?.text ?? false))}
      disabled={presetId !== ''}
      placeholder={presetId === '' ? 'Ví dụ: The camera orbits slowly around the product in soft light (nên viết bằng tiếng Anh)' : 'Đang dùng mẫu. Chọn "Tự viết mô tả" trong danh sách mẫu để tự nhập'}
      ask={chosen ? () => ({ field: 'prompt', feature: 'video', text: sec ? prompt : freeText, seconds: durationSec, audio, room: room!, model: chosen.id }) : null}
      enhance={<EnhanceToggle on={enhance} onChange={setEnhance} />}
    />
  );
  const first = images[0];
  const loop = first !== undefined && endFrame?.id === first.id; // the clip ends on the picture it starts from
  /** Takes an image off; an end frame that is that image goes with it, as a Run takes another member's photo (a company example's) as its end frame only beside it. */
  function dropImage(id: string) {
    setImages((cur) => cur.filter((x) => x.id !== id));
    if (endFrame?.id === id) setEndFrame(null);
    if (beforeLoop.current?.id === id) beforeLoop.current = null;
  }
  /** The model picker, opened from the end frame's hint: the member picks, since another model has another price. */
  function openModels() {
    const trigger = document.getElementById(modelTrigger);
    trigger?.scrollIntoView({ block: 'center', behavior: 'instant' }); // instant: the open panel closes when the form scrolls under it
    trigger?.click();
  }
  // In the sections, the end frame sits in ③ Ending beside the last shot; with free writing or a preset, under the photos.
  // A model without one, or without one beside audio clips, says so in its place while an end frame is held or another model in the list takes one with the ratio and duration chosen.
  const endSlot = chosen?.endFrame ? (
    <div className="end-frame">
      <Slot
        label="Khung hình cuối"
        optional
        empty="Ảnh clip kết thúc ở đó"
        inputLabel="Ảnh khung hình cuối"
        images={endFrame ? [endFrame] : []}
        max={1}
        busy={busy}
        onAdd={(files) => {
          setError('');
          setBusy(true);
          uploadImages(files, 'image', storeId, 'end-frame')
            .finally(loading('Đang tải lên…'))
            .then(([img]) => img && setEndFrame(img), (e) => setError(uploadError(e)))
            .finally(() => setBusy(false));
        }}
        onRemove={() => setEndFrame(null)}
        onPick={setEndFrame}
        storeId={storeId}
      />
      {first && (
        <button type="button" className="end-loop" aria-pressed={loop} disabled={busy} onClick={() => (loop ? setEndFrame(beforeLoop.current) : ((beforeLoop.current = endFrame), setEndFrame(first)))}>
          {loop && <Icon name="check" size={12} />}
          Dùng ảnh đầu làm khung cuối (video lặp)
        </button>
      )}
      {first && endFrame && (
        <figure className="end-path" aria-label="Đầu → Cuối">
          <span aria-hidden="true">Đầu</span>
          <img src={thumbUrl(first.id)} alt="Ảnh đầu" />
          <Icon name="right" size={14} />
          <img src={thumbUrl(endFrame.id)} alt="Khung hình cuối" />
          <span aria-hidden="true">Cuối</span>
        </figure>
      )}
    </div>
  ) : (
    chosen &&
    (endFrame !== null || models?.models.some((m) => m.endFrame && m.supported)) && (
      <p className="help end-off">
        Mô hình này không nhận khung hình cuối{chosen.endFrameWithoutClips ? ' cùng tệp âm thanh' : ''}{endFrame ? ', ảnh khung cuối đã chọn sẽ không được gửi' : ''}.
        <button type="button" className="link-button" onClick={openModels}>
          Chọn mô hình khác
        </button>
      </p>
    )
  );

  return (
    <section aria-labelledby="create-title" className="create">
      <h1 id="create-title" className="sr-only">
        Tạo video
      </h1>
      <div className="create-grid">
        <WorkTabs prefix="create" tabs={tabs} labels={TAB_LABEL} shown={shown} onSelect={setTab} />

        <div className="card form-card" id="create-panel-create" role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? 'create-tab-create' : undefined} hidden={narrow && shown !== 'create'} onPointerDownCapture={recall.touch} onKeyDownCapture={recall.touch}>
          <div className="form-scroll">
            <PageHint href="/create" />
            {/* A click anywhere on the banner opens the picker too; the chip stays the keyboard and screen-reader way in. */}
            <div className="banner" aria-busy={presets === null} onClick={() => setPicking(true)}>
              <CardMedia video={banner.video} poster={banner.poster} />
              <div className="banner-text">
                <strong data-value={presetId}>{current?.label ?? 'Tự viết mô tả'}</strong>
              </div>
              {/* Short like the live "Prompts" chip; the name says what it does. */}
              <button type="button" className="banner-chip" aria-label="Chọn mẫu chuyển động khác" onClick={() => setPicking(true)}>
                <Icon name="edit" size={12} />
                Mẫu chuyển động
              </button>
            </div>

            <div className="dropzone" data-over={dragOver} data-filled={images.length > 0} onDragOver={onDragOver} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
              <input
                ref={fileInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                hidden
                aria-label="Ảnh sản phẩm"
                disabled={!hydrated}
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  void upload(files);
                }}
              />
              <button type="button" className="dropzone-pick" disabled={!hydrated || images.length >= maxImages} onClick={() => fileInput.current?.click()}>
                {images.length === 0 && (
                  <span className="dropzone-plus" aria-hidden="true">
                    <Icon name="plus" size={16} />
                  </span>
                )}
                <span className="dropzone-hint">
                  {images.length === 0
                    ? `Tối đa ${maxImages} ảnh sản phẩm${chosen?.textOnly ? ', hoặc chỉ viết mô tả' : ''}`
                    : images.length >= maxImages
                      ? `Đã đủ ${maxImages} ảnh`
                      : `${images.length}/${maxImages} ảnh, bấm hoặc kéo thêm`}
                </span>
              </button>
              {images.length > 0 && (
                <ul className="thumbs" aria-label="Ảnh đã chọn">
                  {images.map((i) => (
                    <li key={i.id}>
                      <img src={thumbUrl(i.id)} alt={i.filename} />
                      <button type="button" aria-label={`Bỏ ảnh ${i.filename}`} onClick={() => dropImage(i.id)}>
                        <Icon name="x" size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="dropzone-foot">
              <UploadedPhotos taken={images} disabled={!hydrated || busy || images.length >= maxImages} storeId={storeId} onPick={(img) => (setError(''), setImages((cur) => (cur.length < maxImages ? [...cur, img] : cur)))} />
              <ShelfPicker name="Từ kệ sản phẩm" taken={images} disabled={!hydrated || busy || images.length >= maxImages} storeId={storeId} onPick={(img) => (setError(''), setImages((cur) => (cur.length < maxImages ? [...cur, img] : cur)))} />
            </div>
            <ExampleNote images={images} />
            {(!sec || presetId !== '') && endSlot}
            {takes && (
              <div className="field">
                <span id={clipsId} className="field-label">
                  Âm thanh tham chiếu
                </span>
                <div className="slot" role="group" aria-labelledby={clipsId}>
                  <input
                    ref={clipInput}
                    type="file"
                    accept="audio/mpeg,audio/wav,.mp3,.wav"
                    multiple
                    hidden
                    aria-label="Tệp âm thanh tham chiếu"
                    disabled={!hydrated}
                    onChange={(e) => {
                      const files = [...(e.target.files ?? [])];
                      e.target.value = '';
                      void addClips(files);
                    }}
                  />
                  {clips.length > 0 && (
                    <ul className="clips" aria-label="Âm thanh đã chọn">
                      {clips.map((c) => (
                        <li key={c.id}>
                          {c.filename} · {(c.durationMs / 1000).toFixed(1)} giây
                          <button type="button" aria-label={`Bỏ âm thanh ${c.filename}`} onClick={() => setClips((cur) => cur.filter((x) => x.id !== c.id))}>
                            <Icon name="x" size={12} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {clips.length < takes.max && (
                    <button type="button" className="slot-add" aria-label="Tải lên Âm thanh tham chiếu" disabled={!hydrated || busy} onClick={() => clipInput.current?.click()}>
                      <Icon name="plus" size={16} />
                      <span>Tải lên</span>
                    </button>
                  )}
                  <span className="slot-hint">{`Tối đa ${takes.max} tệp MP3 hoặc WAV, mỗi tệp từ 2 giây, tổng tối đa ${takes.seconds} giây`}</span>
                </div>
              </div>
            )}
            {clipsOver && <p className="error" id={fieldIds.clips}>Mô hình này nhận tối đa {takes!.max} tệp âm thanh, tổng {takes!.seconds} giây.</p>}

            {tooLong && (
              <p className="error" id={fieldIds.prompt}>
                {tooLong}
              </p>
            )}

            {/* A preset's prompt replaces everything, so its box stands alone, read-only, without the sections; the card says it is the one sent and keeps the own words. */}
            {presetId !== '' ? (
              <>
                <PresetOrOwn
                  noun="mẫu chuyển động"
                  chosen={current?.label ?? 'Mẫu chuyển động'}
                  onOpen={() => setPicking(true)}
                  onDrop={() => (setPresetId(''), setTimeout(() => document.getElementById(promptId)?.focus()))}
                  box={null}
                  own={null}
                  kept={typed}
                  keptNote="Mô tả bạn đã viết được giữ lại nhưng không gửi khi dùng mẫu."
                />
                {body}
              </>
            ) : (
              <PromptSections
                feature="video"
                mode={mode}
                onMode={switchMode}
                hook={{
                  box: <PhraseChoice kind="hook" label="Hook có sẵn" title="Chọn hook" sub="Cảnh mở đầu giữ chân người xem trong 2 giây đầu. Chọn một hook để điền vào phần Hook, rồi sửa nếu cần." choices={choices} stores={stores} storeId={storeId} text={hookText} onText={setHookText} />,
                  text: hookText,
                  onText: setHookText,
                  ask: chosen ? () => ({ field: 'hook', text: hookText, rest: sectionPrompt({ body: prompt, ending }), model: chosen.id, audio, seconds: durationSec }) : null,
                }}
                ending={{
                  box: <PhraseChoice kind="ending" label="Cảnh kết có sẵn" title="Chọn cảnh kết" sub="Cảnh cuối clip dừng lại ở đó. Chọn một cảnh kết để điền vào phần Cảnh kết, rồi sửa nếu cần." choices={choices} stores={stores} storeId={storeId} text={ending} onText={setEnding} />,
                  text: ending,
                  onText: setEnding,
                  ask: chosen ? () => ({ field: 'ending', text: ending, rest: sectionPrompt({ hook: hookText, body: prompt }), model: chosen.id, audio, seconds: durationSec }) : null,
                  extra: endSlot,
                }}
                templates={PROMPT_TEMPLATES.video}
                packs={packs}
                productType={type || undefined}
                onTemplate={(t) => (sec ? (setHookText(t.hook), setPrompt(t.body), setEnding(t.ending)) : setFreeText(sectionPrompt(t)))}
                filled={typed}
                onRun={() => (canRun ? void run() : (reason?.text ?? false))}
              >
                {body}
              </PromptSections>
            )}
            {/* A preset's own prompt goes as it is (Enhance is off with a preset); only a template editor can read it, so a member's preview stays hidden. */}
            {presetId === '' ? (sec || composed.trim()) && <PromptPreview feature="video" prompts={sent} labels={picked.length > 0 ? picked.map((a) => a.label) : undefined} limit={chosen?.maxPromptChars} note={enhance ? ENHANCE_NOTE : undefined} check={chosen ? { model: chosen.id, audio, seconds: durationSec } : undefined} /> : current?.prompt && <PromptPreview feature="video" prompts={[current.prompt]} limit={chosen?.maxPromptChars} />}

            {presetId === '' && (
              <div className="field">
                <span id={anglesId} className="field-label">
                  Nhiều góc máy (tuỳ chọn)
                </span>
                <CameraTiles labelledBy={anglesId} picked={angles} lockedWhy={lockedWhy} onToggle={(id) => setAngles((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))} />
                <p className="help">Chọn 1 đến {MAX_ANGLES} góc máy: mỗi góc tạo một clip riêng và tính tiền riêng. Không chọn thì tạo một clip như bình thường.</p>
                {lockedNotes.map((w) => (
                  <p key={w} className="help">
                    {w}
                  </p>
                ))}
                {picked.length > 0 && chosen && unit != null && (
                  <p className="help" role="status">
                    {n} clip × {usd(unit)} = {usd(total ?? 0)}
                  </p>
                )}
              </div>
            )}

            <VideoSettings>
              {models && models.models.length > 0 && (
                <ModelPicker
                  models={models.models.map((m) => ({ id: m.id, label: m.label, isMock: m.isMock, supported: m.supported, why: m.supported ? undefined : !m.ratios.includes(ratio) ? `Không có tỉ lệ ${ratio}` : !m.durationsSec.includes(durationSec) ? `Không có ${durationSec} giây` : images.length > m.maxImages ? `Nhận tối đa ${m.maxImages} ảnh` : undefined, rate: ratePct(m), estimateUsd: audio && m.audioEstimateUsd != null ? m.audioEstimateUsd : m.estimateUsd, score: m.score, recommended: m.recommended, resolution: m.resolution, durationsSec: m.durationsSec, audio: m.audioEstimateUsd != null, isNew: m.isNew, creditUsd: m.creditUsd, creditShown: m.creditShown, marks: m.total }))}
                  value={modelId}
                  onChange={setModelId}
                  id={modelTrigger}
                />
              )}
              {models && models.models.length === 0 && <p className="help">Chưa bật mô hình video nào. Admin bật trong Quản trị → Cài đặt → Mô hình.</p>}
              {chosen?.noPeople && images.length > 0 && <NoPeopleNote />}
              {tooMany && chosen && <p className="error" id={fieldIds.images}>Mô hình này nhận tối đa {chosen.maxImages} ảnh.</p>}
              {endOver && <p className="error" id={fieldIds.end}>Mô hình này chỉ nhận khung hình cuối cho clip tối đa {chosen!.endMaxSec} giây.</p>}
              {!endOver && endImagesOver && <p className="error" id={fieldIds.end}>Mô hình này chỉ nhận khung hình cuối khi có tối đa {chosen!.endMaxImages} ảnh. Bỏ bớt ảnh hoặc bỏ khung hình cuối.</p>}
              {resolutions.length > 1 ? (
                <Select label="Độ phân giải" icon="preset" heading="Độ phân giải" value={chosen!.id} options={resolutions.map((m) => ({ value: m.id, label: m.resolution! }))} onChange={setModelId} />
              ) : (
                // One resolution is nothing to choose: the value in the select's place, with no chevron and no menu.
                <div className="field">
                  <span className="field-label">Độ phân giải</span>
                  <span className="select-trigger" data-fixed>
                    <Icon name="preset" />
                    <span className="select-value">{chosen?.resolution ?? 'Theo mô hình'}</span>
                  </span>
                </div>
              )}
              <Select
                label="Thời lượng"
                icon="clock"
                heading="Chọn thời lượng"
                value={String(durationSec)}
                options={durations.map((d) => ({ value: String(d), label: `${d} giây` }))}
                onChange={(v) => setDurationSec(Number(v))}
              />
              <Select
                label="Tỉ lệ khung hình"
                icon="ratio"
                heading="Chọn tỉ lệ khung hình"
                value={ratio}
                options={[...new Set(ratios)].filter((r) => r !== 'auto' || images.length > 0).map((r) => ({ value: r, label: RATIO_LABEL[r] ?? r }))}
                onChange={setRatio}
              />
              <AudioSwitch on={audio} available={chosen?.audioEstimateUsd != null} always={chosen?.alwaysAudio} onChange={setAudio} />
            </VideoSettings>
            {adjusted && adjusted.ratio === ratio && adjusted.durationSec === durationSec && (adjusted.modelId === undefined || adjusted.modelId === modelId) && (
              <p className="help" role="status">
                {adjusted.text}
              </p>
            )}
            <StorePicker label="Cửa hàng/Thương hiệu" heading="Chọn cửa hàng hoặc thương hiệu" value={storeId} stores={stores} noneLabel="Không chọn" onChange={setStoreId} onPin={togglePin} />

            {models?.monthToDate && (
              <p className="help">
                Tháng này bạn đã dùng: {usd(models.monthToDate.usd)}
                {models.monthToDate.provisional && <span className="tag">Tạm tính</span>}
                {models.remainingBudgetUsd !== undefined && <span> · Ngân sách tháng còn lại của công ty: {usd(models.remainingBudgetUsd)}</span>}
              </p>
            )}
            <Templates
              feature="video"
              data={() => ({ images: images.map((i) => i.id), endFrame: endAssetId, clips: audioAssetIds ? clips.map((c) => c.id) : undefined, ...(presetId ? { presetId } : { prompt: composed.trim(), enhance, ...sections, promptMode: mode }), audio: audio ? 'on' : 'off', ratio, durationSec, modelId, storeId })}
              store={stores.find((s) => s.id === storeId) ?? null}
            />
          </div>

          {(error || notice || priced === 'failed') && (
            <div className="form-message">
              {priced === 'failed' && (
                <button type="button" onClick={() => (setListed(null), setRefetch((n) => n + 1))}>
                  Thử lại
                </button>
              )}
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <FormNotice text={notice} onHistory={narrow ? () => setTab('history') : undefined} />
            </div>
          )}
          {reason && !reason.near && (
            <p className="help" id={reasonId} role="status">
              {reason.text}
            </p>
          )}
          <div className="runbar">
            <RunSummary items={[chosen?.label, ratio, `${durationSec} giây`, audioOn && 'có âm thanh']} />
            <FreeLeft />
            <button type="button" className="primary run" disabled={!canRun} aria-describedby={reason ? (reason.near ? fieldIds[reason.near] : reasonId) : undefined} onClick={() => void run()}>
              {busy ? (
                'Đang gửi…'
              ) : (
                <>
                  {picked.length > 0 ? `Tạo ${n} clip` : 'Tạo video'}
                  {total !== undefined && <span className="run-cost">· {priced === 'ready' ? usd(total) : '…'}</span>}
                </>
              )}
            </button>
          </div>
        </div>

        <div className={!narrow && historySize === 0 ? 'side history-small' : 'side'} id={`create-panel-${shown === 'create' ? 'history' : shown}`} role="tabpanel" aria-labelledby={`create-tab-${shown === 'create' ? 'history' : shown}`} hidden={narrow && shown === 'create'}>
          {!narrow && shown === 'examples' && <SizeSlider size={gallerySize} onChange={resizeGallery} />}
          {!narrow && shown === 'history' && <SizeSlider size={historySize} last={1} onChange={resizeHistory} />}
          {shown === 'examples' && curated.failed && <LoadError text="Không tải được kết quả của công ty." onRetry={() => setCuratedTry((n) => n + 1)} />}
          {shown === 'examples' && samplesFailed() && <LoadError text="Không tải được ví dụ." onRetry={reloadSamples} />}
          {shown === 'examples' && curated.admin && curated.clips.length > 1 && <ExampleOrder feature="video" onSaved={() => setCuratedTry((n) => n + 1)} />}
          {shown === 'examples' && <ProductTypeFilter items={curated.clips} value={type} onChange={setChosenType} />}
          {shown === 'examples' && (samplesPending() || !(curated.loaded || curated.failed)) ? (
            <TileSkeleton />
          ) : shown === 'examples' ? (
            <div className="masonry" role="group" aria-label="Video ví dụ">
              {splitColumns(tiles, narrow ? 2 : Math.max(1, (wide ? 4 : 3) + 1 - gallerySize)).map((column, c) => (
                <ul key={c} className="masonry-col">
                  {column.map((ex) => {
                    if ('clip' in ex) {
                      const { clip } = ex;
                      const kind = clip.productType ? (PRODUCT_TYPES[clip.productType] ?? null) : null;
                      const name = [clip.modelLabel, clip.ratio, kind].filter(Boolean).join(', '); // as the other Examples tabs name a company result
                      return (
                        <li key={clip.id} className="example">
                          <Preview src={`/api/assets/${clip.videoAssetId}/content`} poster={clip.posterAssetId ? thumbUrl(clip.posterAssetId) : ''} width={ex.width} height={ex.height} title={name} paused={picking || detail !== null || curatedId !== null} onHover />
                          <button type="button" className="example-open" aria-label={`Xem chi tiết video ${name}`} onClick={() => setCuratedId(clip.id)}>
                            <span className="example-caption">
                              {clip.modelLabel}
                              <span className="example-model" aria-hidden="true">
                                {kind}
                              </span>
                            </span>
                          </button>
                          <button type="button" className="example-use" aria-label={`Dùng ví dụ này: ${name}`} onClick={() => applyRecipe(clip.id)}>
                            Dùng ví dụ này
                          </button>
                        </li>
                      );
                    }
                    const model = exampleModel(tileDetails[ex.id], models?.models);
                    // A model loop is named by its model (thirty tiles all titled "model demo" told nothing apart), with what it is under it.
                    const [title, sub] = titleOf(ex) === DEMO_TITLE && model ? [model, 'Video mẫu của mô hình'] : [titleOf(ex), model];
                    return (
                      <li key={ex.id} className="example">
                        <Preview src={media(ex.src)} poster={media(ex.poster)} width={ex.width} height={ex.height} title={title} paused={picking || detail !== null || curatedId !== null} onHover />
                        <button type="button" className="example-open" onClick={() => setDetail(ex)}>
                          <span className="example-caption">
                            {title}
                            <span className="example-model" aria-hidden="true">
                              {sub}
                            </span>
                          </span>
                        </button>
                        <button type="button" className="example-use" aria-label={`Dùng ví dụ này: ${[title, sub].filter(Boolean).join(', ')}`} onClick={() => (have.has(`${ex.id}.json`) ? recreate(exampleFrom({ example: ex.id })!) : fillFromExample(ex))}>
                          Dùng ví dụ này
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ))}
            </div>
          ) : shown === 'about' ? (
            <About page="create" models={models?.models} />
          ) : (
            <FormContext.Provider value={{ recreate, apply, photo: (p) => void take(p), has: (asset) => images.some((i) => i.id === asset), prompt: copyPrompt }}>
              <Tray feature="video" />
            </FormContext.Provider>
          )}
        </div>
      </div>

      <Modal open={picking} onClose={() => setPicking(false)} label="Bộ sưu tập mẫu chuyển động">
        <h2>Chọn mẫu chuyển động</h2>
        <p className="modal-sub">Mỗi mẫu là một kiểu chuyển động có sẵn, kèm video ví dụ; chọn mẫu sẽ thay cả prompt. Hoặc tự viết mô tả.</p>
        <ul className="preset-grid" aria-label="Danh sách mẫu chuyển động">
          {/* The free prompt leads, as "General" does on the live picker: it is the default choice. */}
          <li className="preset-card">
            {free.video ? <Preview src={free.video} poster={free.poster ?? ''} width={3} height={4} title="Tự viết mô tả" /> : <div className="banner-empty" />}
            <button
              type="button"
              data-value=""
              aria-pressed={presetId === ''}
              onClick={() => {
                setPresetId('');
                setPicking(false);
              }}
            >
              Tự viết mô tả
            </button>
          </li>
          <PresetSections
            presets={editable ?? presets ?? []}
            card={(p) => {
              const m = presetMedia(p.id);
              const off = p.enabled === false; // shown to an editor only, who can switch it back on
              return (
                <li key={p.id} className={off ? 'preset-card off' : 'preset-card'}>
                  {m.video ? <Preview src={m.video} poster={m.poster ?? ''} width={3} height={4} title={p.label} /> : <div className="banner-empty" />}
                  {off ? (
                    <span className="preset-name">
                      {p.label}
                      <span className="tag">Đang tắt</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-value={p.id}
                      aria-pressed={p.id === presetId}
                      onClick={() => {
                        setPresetId(p.id);
                        setPicking(false);
                      }}
                    >
                      {p.label}
                    </button>
                  )}
                  {usesLine(p.uses) && <span className="muted preset-uses">{usesLine(p.uses)}</span>}
                  {/* After the name, so the picker's buttons still read name first; it sits above the name's card-wide click area. */}
                  {(canEdit || canPropose) && (
                    <button type="button" className="preset-edit" aria-label={canEdit ? `Sửa mẫu ${p.label}` : `Đề xuất sửa mẫu ${p.label}`} onClick={() => setDraft({ preset: p, propose: !canEdit })}>
                      <Icon name="edit" size={12} />
                      <span>{canEdit ? 'Sửa' : 'Đề xuất sửa'}</span>
                    </button>
                  )}
                </li>
              );
            }}
          />
        </ul>
        {/* Below the grid, so the first row keeps its place under the header. */}
        <div className="preset-actions">
          {(canEdit || canPropose) && (
            <button type="button" className="link-button" onClick={() => setDraft({ preset: null, propose: !canEdit })}>
              {canEdit ? 'Thêm mẫu' : 'Đề xuất mẫu mới'}
            </button>
          )}
          {canEdit && (
            <button type="button" className="link-button" onClick={() => setReviewing(true)}>
              Chờ duyệt ({pending?.count ?? 0})
            </button>
          )}
        </div>
      </Modal>
      <PresetForm
        draft={draft}
        onClose={() => setDraft(null)}
        onSaved={(text) => {
          setDraft(null);
          notify(text);
          void refreshPresets();
        }}
        onWritten={() => void refreshPresets()}
      />
      <PendingProposals
        open={reviewing}
        proposals={pending?.list ?? null}
        onClose={() => setReviewing(false)}
        onDecided={(text) => {
          if (text) notify(text);
          void refreshPresets();
          void loadPending().then(setPending, () => setPending({ list: [], count: 0 }));
        }}
      />

      {curatedAt >= 0 && <ClipDetail clips={shownCurated} index={curatedAt} admin={curated.admin} onUse={(c) => applyRecipe(c.id)} onIndex={(i) => setCuratedId(i === null ? null : (shownCurated[i]?.id ?? null))} onChange={(c) => setCurated((cur) => ({ ...cur, clips: cur.clips.map((o) => (o.id === c.id ? c : o)) }))} />}
      {/* The live Example dialog (REA-video V01, measured 2026-10-23): the clip on black with Close at its top-left, the details column,
          and Previous/Next as round buttons at the viewport edges that stop at the first and last sample. Nothing here submits a job. */}
      <Modal open={detail !== null} onClose={() => setDetail(null)} label="Chi tiết ví dụ" className="example-detail">
        {detail && (
          <>
            <div className="detail-media">
              <Preview key={detail.id} src={media(detail.src)} poster={media(detail.poster)} width={detail.width} height={detail.height} title={titleOf(detail)} />
            </div>
            {/* Before the details, so Tab meets Previous and Next first. Stepping onto an end hides the pressed button, so the focus moves to the other one. */}
            <button
              ref={prevStep}
              type="button"
              className="detail-step prev"
              aria-label="Ví dụ trước"
              hidden={detailAt <= 0}
              onClick={() => {
                setDetail(examples[detailAt - 1]!);
                if (detailAt - 1 === 0) nextStep.current?.focus();
              }}
            >
              <Icon name="left" size={20} />
            </button>
            <button
              ref={nextStep}
              type="button"
              className="detail-step next"
              aria-label="Ví dụ sau"
              hidden={detailAt >= examples.length - 1}
              onClick={() => {
                setDetail(examples[detailAt + 1]!);
                if (detailAt + 1 === examples.length - 1) prevStep.current?.focus();
              }}
            >
              <Icon name="right" size={20} />
            </button>
            <div className="detail-info">
              {/* As on Fash (checked 2026-10-29): the preset chip only for a sample made from a preset, then the model, and no title over the prompt. */}
              {details ? (
                detailPreset && (
                  <span className="detail-chip">
                    <img src={presetMedia(detailPreset.id).poster ?? media(detail.poster)} alt="" width={36} height={36} />
                    {detailPreset.label}
                  </span>
                )
              ) : (
                <span className="detail-chip">
                  <img src={media(exampleForPreset(detail.presetId, have)?.poster ?? detail.poster)} alt="" width={36} height={36} />
                  {presets?.find((p) => p.id === detail.presetId)?.label}
                </span>
              )}
              <h2 className={details ? 'sr-only' : undefined}>{titleOf(detail)}</h2>
              {detailModel && (
                <Tap on={() => pickModel(details!.modelId!, `Đã chọn mô hình ${detailModel}`)} label={`Dùng mô hình ${detailModel}`} className="detail-model">
                  {detailModel}
                </Tap>
              )}
              {details?.prompt && (
                <Tap on={() => copyPrompt(details.prompt!)} label="Chép vào ô mô tả" className="detail-prompt">
                  {details.prompt}
                </Tap>
              )}
              {details ? (
                <ul className="detail-inputs" aria-label="Ảnh đầu vào">
                  {details.images.map((i) => (
                    <li key={i.sample}>
                      <Tap on={() => void take(i)}>
                        <img className="detail-input" src={`/api/samples/${i.sample}`} alt={i.sample} width={48} height={48} />
                      </Tap>
                    </li>
                  ))}
                </ul>
              ) : (
                <img className="detail-input" src={media(detail.poster)} alt="Khung hình ví dụ" width={48} height={48} />
              )}
              <ul className="detail-pills" aria-label="Thông số">
                {details?.resolution && (
                  <li aria-label={`Độ phân giải ${details.resolution}`}>
                    <Tap on={detailModel ? () => pickModel(details.modelId!, `Đã chọn độ phân giải ${details.resolution}`) : undefined}>{details.resolution}</Tap>
                  </li>
                )}
                <li aria-label={`Thời lượng ${details?.durationSec ?? detail.durationSec} giây`}>
                  <Tap on={details?.durationSec ? () => apply({ durationSec: details.durationSec! }) : undefined}>{details?.durationSec ?? detail.durationSec}s</Tap>
                </li>
                <li aria-label={`Tỉ lệ ${details?.aspect ?? detail.aspect}`}>
                  <Tap on={details ? () => apply({ ratio: details.ratio }) : undefined}>{details?.aspect ?? detail.aspect}</Tap>
                </li>
              </ul>
              <div className="detail-foot">
                <p className="detail-date">{details ? fmtDate(details.date) : 'Ví dụ minh họa'}</p>
                <div className="detail-tools">
                  <a href={media(detail.src)} download aria-label="Tải video ví dụ" title="Tải video ví dụ">
                    <Icon name="download" />
                  </a>
                  <a href={media(detail.src)} target="_blank" rel="noreferrer" aria-label="Mở bản gốc trong tab mới" title="Mở bản gốc trong tab mới">
                    <Icon name="external" />
                  </a>
                </div>
                {details ? (
                  <button type="button" className="detail-use" onClick={() => (recreate(exampleFrom({ example: detail.id })!), narrow && setDetail(null))}>
                    <Icon name="copy" />
                    Dùng lại
                  </button>
                ) : (
                  <button type="button" className="detail-use" onClick={() => fillFromExample(detail)}>
                    <Icon name="copy" />
                    Dùng ví dụ này
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </Modal>
    </section>
  );
}
