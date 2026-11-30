import { expect, test } from 'vitest';
import { exampleFrom } from './reuse';
import { cardSample, EXAMPLES, exampleForPreset, exampleModel, examplesFor, exampleTitle, GALLERY_SAMPLES, numberedSamples, splitColumns } from './examples';

test('the samples cover four aspects and never set a ratio the job form lacks', () => {
  expect(new Set(EXAMPLES.map((e) => e.aspect))).toEqual(new Set(['16:9', '1:1', '3:4', '9:16']));
  for (const e of EXAMPLES) {
    if (e.ratio) expect(['9:16', '1:1']).toContain(e.ratio);
    else expect(['16:9', '3:4']).toContain(e.aspect);
  }
  expect(EXAMPLES.length).toBeGreaterThanOrEqual(9);
  expect(new Set(EXAMPLES.slice(0, 9).map((e) => e.height / e.width)).size).toBeGreaterThanOrEqual(3);
});

test('splitColumns keeps every tile once, in order within a column, and levels the columns', () => {
  const columns = splitColumns(EXAMPLES, 3);
  expect(columns.flat().map((e) => e.id).sort()).toEqual(EXAMPLES.map((e) => e.id).sort());
  const height = (col: typeof EXAMPLES) => col.reduce((sum, e) => sum + e.height / e.width, 0);
  const heights = columns.map(height);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1.8); // under one tall tile
  for (const col of columns) {
    const indexes = col.map((e) => EXAMPLES.indexOf(e));
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  }
});

test('numbered samples keep their prefix and extension and sort by number', () => {
  const have = new Set(['image-example-10.jpg', 'image-example-2.jpg', 'image-example-1.jpg', 'image-example-01.jpg', 'image-example-x.jpg', 'image-example-3.mp4', 'try-on-example-1.jpg', 'image-example-.jpg']);
  expect(numberedSamples(have, 'image-example-', 'jpg')).toEqual(['image-example-1.jpg', 'image-example-2.jpg', 'image-example-10.jpg']);
  expect(numberedSamples(have, 'image-example-', 'mp4')).toEqual(['image-example-3.mp4']);
  expect(numberedSamples(new Set(), 'image-example-', 'jpg')).toEqual([]);
});

test('the two Try-On apps have an Examples tab of their own prefix, and every prefix is one Recreate reads', () => {
  expect(GALLERY_SAMPLES).toMatchObject({ jewelry_try_on: 'jewelry-try-on-example-', lingerie_try_on: 'lingerie-try-on-example-', product_recolor: 'product-recolor-example-', listing_set: 'listing-set-example-', motion_control: 'motion-control-example-', print_fix: 'print-fix-example-', seamless_pattern: 'seamless-pattern-example-' });
  for (const prefix of Object.values(GALLERY_SAMPLES)) expect(exampleFrom({ example: `${prefix}3` })).toBe(`/api/samples/${prefix}3.json`);
  // Each tab lists only its own results: not the photos of an example, the template library, nor another page's samples.
  const have = new Set(['jewelry-try-on-example-2.jpg', 'jewelry-try-on-example-1.jpg', 'jewelry-try-on-example-1-template.jpg', 'jewelry-template-neck-01.jpg', 'lingerie-try-on-example-1.jpg', 'try-on-example-1.jpg']);
  expect(numberedSamples(have, GALLERY_SAMPLES.jewelry_try_on!, 'jpg')).toEqual(['jewelry-try-on-example-1.jpg', 'jewelry-try-on-example-2.jpg']);
  expect(numberedSamples(have, GALLERY_SAMPLES.lingerie_try_on!, 'jpg')).toEqual(['lingerie-try-on-example-1.jpg']);
  expect(numberedSamples(have, GALLERY_SAMPLES.try_on!, 'jpg')).toEqual(['try-on-example-1.jpg']);
});

test('a card plays its uploaded loop over its uploaded still, and falls back to the given still or nothing', () => {
  const have = new Set(['app-reframe.mp4', 'app-reframe.jpg', 'model-veo-3-1.jpg', 'preset-turn-around.mp4']);
  expect(cardSample(have, 'app-reframe')).toEqual({ video: '/api/samples/app-reframe.mp4', poster: '/api/samples/app-reframe.jpg' });
  expect(cardSample(have, 'model-veo-3-1')).toEqual({ video: null, poster: '/api/samples/model-veo-3-1.jpg' });
  expect(cardSample(have, 'preset-turn-around', '/fixtures/examples/example-1.jpg')).toEqual({ video: '/api/samples/preset-turn-around.mp4', poster: '/fixtures/examples/example-1.jpg' });
  expect(cardSample(have, 'app-face-swap')).toEqual({ video: null, poster: null });
});

test('the Examples tab keeps the ten fixture clips and adds only the further sample clips that are uploaded, in order', () => {
  expect(examplesFor(new Set())).toEqual(EXAMPLES);
  const ids = examplesFor(new Set(['example-12.mp4', 'example-11.mp4', 'example-12.jpg', 'example-99.mp4'])).map((e) => e.id);
  expect(ids.slice(10)).toEqual(['example-11', 'example-12']);
  expect(ids).toHaveLength(12);
});

test('an uploaded clip that replaces a fixture keeps its own size, and "use this sample" follows it', () => {
  const [first, , , , , sixth] = examplesFor(new Set(['example-1.mp4', 'example-6.mp4']));
  expect(first).toMatchObject({ id: 'example-1', aspect: '3:4', width: 1248, height: 1664 });
  expect(first!.ratio).toBeUndefined(); // the form has no 3:4
  expect(sixth).toMatchObject({ id: 'example-6', aspect: '16:9', width: 1920, height: 1080 });
  expect(sixth!.ratio).toBeUndefined();
  expect(examplesFor(new Set(['example-2.mp4']))[1]).toMatchObject({ aspect: '9:16', ratio: '9:16', width: 1088, height: 1920 });
});

test('an uploaded clip drops the fixture title and preset, and is named from its details file', () => {
  const presets = [{ id: 'head-to-toe-shot', label: 'Quét từ chân lên đầu' }];
  const ninth = examplesFor(new Set(['example-9.mp4']))[8]!;
  expect(ninth).toMatchObject({ id: 'example-9', title: 'Video ví dụ 9', presetId: '' });
  expect(exampleTitle(ninth, { presetId: 'head-to-toe-shot' }, presets)).toBe('Quét từ chân lên đầu');
  expect(exampleTitle(ninth, { presetId: null }, presets)).toBe('Tự viết mô tả');
  expect(exampleTitle(ninth, { presetId: 'gone' }, presets)).toBe('Tự viết mô tả');
  expect(exampleTitle(ninth, undefined, presets)).toBe('Video ví dụ 9');
  expect(exampleTitle(EXAMPLES[8]!, undefined, null)).toBe('Bàn làm việc ngang'); // the fixture still stands for its preset
});

test('a preset borrows its fixture clip only while no uploaded clip has taken the name', () => {
  expect(exampleForPreset('lifestyle-table', new Set())?.id).toBe('example-3');
  expect(exampleForPreset('lifestyle-table', new Set(['example-3.mp4']))?.id).toBe('example-9');
  expect(exampleForPreset('lifestyle-table', new Set(['example-3.mp4', 'example-9.mp4']))).toBeUndefined();
});

test('a tile shows the label of the model its details file names, else nothing', () => {
  const models = [{ id: 'kling-3-pro', label: 'Kling 3.0 Pro' }];
  expect(exampleModel({ modelId: 'kling-3-pro' }, models)).toBe('Kling 3.0 Pro');
  expect(exampleModel({ modelId: 'gone' }, models)).toBeNull();
  expect(exampleModel({ modelId: null }, models)).toBeNull();
  expect(exampleModel(undefined, models)).toBeNull();
  expect(exampleModel({ modelId: 'kling-3-pro' }, null)).toBeNull();
});

test("Explore's model loops show as model demos once uploaded, named by the model their details file names, a pair's twin included", () => {
  const demo = examplesFor(new Set(['example-45.mp4'])).find((e) => e.id === 'example-45')!;
  expect(demo).toMatchObject({ title: 'Video mẫu của mô hình', aspect: '16:9', src: '/api/samples/example-45.mp4' });
  expect(examplesFor(new Set()).some((e) => e.id === 'example-45')).toBe(false);
  expect(exampleTitle(demo, { presetId: null, prompt: null }, [])).toBe('Video mẫu của mô hình');
  expect(exampleTitle(demo, { presetId: null, prompt: 'A walk' }, [])).toBe('Tự viết mô tả');
  expect(exampleModel({ modelId: 'gemini-omni-flash' }, [{ id: 'gemini-omni-flash-vertex', label: 'Gemini Omni Flash', pairIds: ['gemini-omni-flash-vertex', 'gemini-omni-flash'] }])).toBe('Gemini Omni Flash');
});
