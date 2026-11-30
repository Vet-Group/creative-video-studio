// The sample clips behind the Examples tab and the preset cards. They are fixtures (see public/fixtures/examples/README.md)
// until bake-off clips exist; each stands for one preset. Nothing here is a job, a price or a model option.
export type Aspect = '16:9' | '1:1' | '3:4' | '4:3' | '9:16';

export interface Example {
  id: string;
  title: string;
  presetId: string;
  /** What the tile looks like. It is not a form option: the job form offers only the ratios the models support. */
  aspect: Aspect;
  /** The form ratio "use this sample" sets; absent when the form offers no such ratio, so the form keeps its own. */
  ratio?: '9:16' | '1:1';
  durationSec: number;
  width: number;
  height: number;
  src: string;
  poster: string;
}

const clip = (n: number, title: string, presetId: string, aspect: Aspect, width: number, height: number): Example => ({
  id: `example-${n}`,
  title,
  presetId,
  aspect,
  ...(aspect === '9:16' || aspect === '1:1' ? { ratio: aspect } : {}),
  durationSec: 5,
  width,
  height,
  src: `/fixtures/examples/example-${n}.mp4`,
  poster: `/fixtures/examples/example-${n}.jpg`,
});

// Keep the sizes in step with apps/worker/src/example-fixtures.test.ts.
export const EXAMPLES: Example[] = [
  clip(1, 'Cận cảnh lấp lánh', 'gentle-push-in', '9:16', 180, 320),
  clip(2, 'Xoay chậm tại chỗ', 'slow-orbit', '1:1', 240, 240),
  clip(3, 'Đặt trên bàn đời thường', 'lifestyle-table', '9:16', 180, 320),
  clip(4, 'Lướt gần lấp lánh', 'light-sweep', '1:1', 240, 240),
  clip(5, 'Sản phẩm lơ lửng', 'floating-reveal', '9:16', 180, 320),
  clip(6, 'Cầm trên tay', 'handheld-product', '9:16', 180, 320),
  clip(7, 'Toàn cảnh trượt ngang', 'light-sweep', '16:9', 320, 180),
  clip(8, 'Cận cảnh chi tiết', 'gentle-push-in', '3:4', 240, 320),
  clip(9, 'Bàn làm việc ngang', 'lifestyle-table', '16:9', 320, 180),
  clip(10, 'Treo trên giá', 'handheld-product', '3:4', 240, 320),
];

/** The reference site's other example clips (owner, 2026-10-26: show all of them). They exist only as uploaded samples, with no fixture behind them. */
const more = (n: number, aspect: Aspect, width: number, height: number, durationSec: number): Example => ({
  id: `example-${n}`,
  title: `Video ví dụ ${n}`,
  presetId: '',
  aspect,
  ...(aspect === '9:16' || aspect === '1:1' ? { ratio: aspect } : {}),
  durationSec,
  width,
  height,
  src: `/api/samples/example-${n}.mp4`,
  poster: `/api/samples/example-${n}.jpg`,
});

/** The title of a model loop's tile; the tile shows its model's name instead when the details file names one (CreateForm). */
export const DEMO_TITLE = 'Video mẫu của mô hình';

/** Explore's model loops, shown here too (owner, 2026-11-09). No prompt is behind them, so the tile keeps this title and its details file names the model. */
const demo = (n: number, aspect: Aspect, width: number, height: number, durationSec: number): Example => ({ ...more(n, aspect, width, height, durationSec), title: DEMO_TITLE });

export const MORE_EXAMPLES: Example[] = [
  more(11, '9:16', 408, 720, 6),
  more(12, '9:16', 408, 720, 8),
  more(13, '9:16', 402, 720, 6),
  more(14, '9:16', 408, 720, 8),
  more(15, '9:16', 400, 720, 8),
  more(16, '9:16', 400, 720, 5),
  more(17, '3:4', 540, 720, 8),
  more(18, '3:4', 540, 720, 8),
  more(19, '3:4', 540, 720, 8),
  more(20, '9:16', 406, 720, 7),
  more(21, '9:16', 400, 720, 5),
  more(22, '3:4', 576, 720, 5),
  more(23, '3:4', 576, 720, 6),
  more(24, '9:16', 400, 720, 6),
  more(25, '9:16', 406, 720, 8),
  more(26, '9:16', 406, 720, 6),
  more(27, '16:9', 720, 406, 6),
  more(28, '9:16', 406, 720, 6),
  more(29, '16:9', 720, 406, 6),
  more(30, '16:9', 720, 406, 6),
  more(31, '1:1', 720, 720, 6),
  more(32, '1:1', 720, 720, 6),
  more(33, '1:1', 720, 720, 6),
  more(34, '9:16', 406, 720, 6),
  more(35, '9:16', 406, 720, 6),
  demo(36, '16:9', 720, 396, 6),
  demo(37, '16:9', 720, 408, 6),
  demo(38, '16:9', 720, 406, 6),
  demo(39, '1:1', 720, 720, 8),
  demo(40, '16:9', 720, 396, 6),
  demo(41, '16:9', 720, 406, 6),
  demo(42, '16:9', 720, 406, 5),
  demo(43, '16:9', 720, 406, 5),
  demo(44, '1:1', 720, 720, 5),
  demo(45, '16:9', 720, 400, 6),
  demo(46, '1:1', 720, 720, 6),
  demo(47, '16:9', 720, 406, 5),
  demo(48, '16:9', 720, 412, 5),
  demo(49, '16:9', 720, 406, 6),
  demo(50, '16:9', 720, 406, 6),
  demo(51, '16:9', 720, 412, 5),
  demo(52, '16:9', 720, 412, 5),
  demo(53, '1:1', 720, 720, 6),
  demo(54, '9:16', 720, 1270, 5),
  demo(55, '1:1', 720, 720, 5),
  demo(56, '16:9', 720, 406, 5),
  demo(57, '9:16', 720, 1280, 5),
  demo(58, '9:16', 720, 1280, 5),
  demo(59, '4:3', 720, 540, 6),
  demo(60, '1:1', 720, 720, 4),
  demo(61, '16:9', 720, 406, 4),
  demo(62, '1:1', 720, 720, 6),
  demo(63, '16:9', 720, 406, 6),
  demo(64, '16:9', 720, 406, 6),
  demo(65, '16:9', 720, 402, 5),
];

/** The reference site's clips uploaded over the fixtures, in their own sizes (measured on the live samples 2026-10-27), so each tile keeps its clip's shape. */
const UPLOADED_SIZE: Record<string, [Aspect, number, number]> = {
  'example-1': ['3:4', 1248, 1664],
  'example-2': ['9:16', 1088, 1920],
  'example-3': ['3:4', 1244, 1664],
  'example-4': ['16:9', 1920, 1080],
  'example-5': ['9:16', 1088, 1920],
  'example-6': ['16:9', 1920, 1080],
  'example-7': ['1:1', 1440, 1440],
  'example-8': ['9:16', 1088, 1920],
  'example-9': ['3:4', 1248, 1664],
  'example-10': ['1:1', 1440, 1440],
};

/** An uploaded clip is another video than the fixture it replaced, so it drops the fixture's title and preset too: its details file names them (exampleTitle). */
function uploaded(e: Example, have: ReadonlySet<string>): Example {
  if (!have.has(`${e.id}.mp4`)) return e;
  const { ratio: _fixtureRatio, ...rest } = e;
  const [aspect, width, height] = UPLOADED_SIZE[e.id] ?? [e.aspect, e.width, e.height];
  return { ...rest, title: `Video ví dụ ${e.id.slice('example-'.length)}`, presetId: '', aspect, width, height, ...(aspect === '9:16' || aspect === '1:1' ? { ratio: aspect } : {}) };
}

/** A tile's name: the preset its details file names, "Tự viết mô tả" for a free prompt, else (no details yet, or neither a preset nor a prompt) the clip's own title. */
export function exampleTitle(ex: Example, details: { presetId: string | null; prompt?: string | null } | undefined, presets: readonly { id: string; label: string }[] | null): string {
  if (!details || (!details.presetId && details.prompt === null)) return ex.title;
  return (details.presetId && presets?.find((p) => p.id === details.presetId)?.label) || 'Tự viết mô tả';
}

/** The label of the model a tile's details file names, so tiles that share a name still differ; null when the file names none or the model is not offered. */
export const exampleModel = (details: { modelId?: string | null } | undefined, models: readonly { id: string; label: string; pairIds?: string[] }[] | null | undefined): string | null =>
  (details?.modelId && models?.find((m) => m.id === details.modelId || m.pairIds?.includes(details.modelId!))?.label) || null; // a pair is listed by one of its rows

/** The Examples tab: the ten fixture-backed clips, then each further sample clip that is uploaded. */
export const examplesFor = (have: ReadonlySet<string>): Example[] => [...EXAMPLES.map((e) => uploaded(e, have)), ...MORE_EXAMPLES.filter((e) => have.has(`${e.id}.mp4`))];

/** The uploaded sample named `name` (lib/samples.ts) when it exists, else `fallback`; by default the name is the fallback's file name. */
export function sampleSrc(have: ReadonlySet<string>, fallback: string, name = fallback.slice(fallback.lastIndexOf('/') + 1)): string {
  return have.has(name) ? `/api/samples/${name}` : fallback;
}

/** A card's samples: the uploaded `<base>.mp4` loop, if any, and the uploaded `<base>.jpg` as its still, else `fallback`. */
export function cardSample(have: ReadonlySet<string>, base: string, fallback: string | null = null): { video: string | null; poster: string | null } {
  return { video: have.has(`${base}.mp4`) ? `/api/samples/${base}.mp4` : null, poster: have.has(`${base}.jpg`) ? `/api/samples/${base}.jpg` : fallback };
}

/** Each Examples tab's fixed samples (components/image-tools.tsx Gallery, and Create's own clips), by the feature whose results an Admin may put beside them. */
export const GALLERY_SAMPLES: Record<string, string> = { video: 'example-', image: 'image-example-', try_on: 'try-on-example-', marketing: 'marketing-example-', jewelry_try_on: 'jewelry-try-on-example-', lingerie_try_on: 'lingerie-try-on-example-', pose_generator: 'pose-generator-example-', product_recolor: 'product-recolor-example-', listing_set: 'listing-set-example-', motion_control: 'motion-control-example-', video_edit: 'video-edit-example-', print_fix: 'print-fix-example-', seamless_pattern: 'seamless-pattern-example-' };

/** The uploaded samples named `<prefix><n>.<ext>` (n = 1, 2, ...), in number order: the fixed sample tiles of a gallery. */
export function numberedSamples(have: ReadonlySet<string>, prefix: string, ext: 'jpg' | 'mp4'): string[] {
  const n = (name: string) => Number(name.slice(prefix.length, -ext.length - 1));
  return [...have].filter((name) => name.startsWith(prefix) && name.endsWith(`.${ext}`) && /^[1-9]\d*$/.test(name.slice(prefix.length, -ext.length - 1))).sort((a, b) => n(a) - n(b));
}

/** The fixture clip that stands for a preset, unless an uploaded clip (another video) has taken its name. */
export const exampleForPreset = (presetId: string, have: ReadonlySet<string>): Example | undefined => EXAMPLES.find((e) => e.presetId === presetId && !have.has(`${e.id}.mp4`));

/** Deals the tiles into columns, each to the currently shortest one, so the columns end level and every tile keeps its aspect ratio. */
export function splitColumns<T extends { width: number; height: number }>(items: T[], count: number): T[][] {
  const columns: T[][] = Array.from({ length: count }, () => []);
  const heights = new Array<number>(count).fill(0);
  for (const item of items) {
    const shortest = heights.indexOf(Math.min(...heights));
    columns[shortest]!.push(item);
    heights[shortest]! += item.height / item.width;
  }
  return columns;
}
