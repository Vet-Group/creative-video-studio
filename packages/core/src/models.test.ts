import { describe, expect, test } from 'vitest';
import { ALWAYS_AUDIO, BAKEOFF_MODELS, estimateUsd, extraInputUsd, type ImageSize, imagePricesFor, PROMPT_CEILING, promptLimit, usdPerSecondFor, usdPerSecondWithVideo, validateRequest, videoRunUsd } from './models';

describe.each(BAKEOFF_MODELS)('$id', (model) => {
  const ok = { ratio: '9:16', durationSec: 5, imageCount: 1 };

  test('accepts the thrift settings', () => {
    expect(validateRequest(model, { ...ok, durationSec: model.thrift!.durationSec })).toBeNull();
    expect(validateRequest(model, { ...ok, ratio: '1:1', imageCount: model.maxImages })).toBeNull();
  });

  test.each([
    ['4:3', { ratio: '4:3' }],
    ['2 s', { durationSec: 2 }],
    ['16 s', { durationSec: 16 }],
    ['too many images', { imageCount: model.maxImages + 1 }],
    ['no images', { imageCount: 0 }],
  ])('rejects %s', (_name, change) => {
    expect(validateRequest(model, { ...ok, ...change })).not.toBeNull();
  });

  test('every fact has a source with a URL (or a repo path for a measurement) and a read date', () => {
    for (const field of ['ratios', 'durationsSec', 'maxImages', 'outputResolution', 'usdPerSecond', 'billedAmountField']) {
      expect(model.sources[field]?.url).toMatch(/^(https:\/\/|scripts\/)/);
      expect(model.sources[field]?.readAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

test('ids and labels match the row seeded by migration 0002, and Kling carries the resolution B.5a measured', () => {
  expect(BAKEOFF_MODELS.map((m) => [m.id, m.label])).toEqual([['kling-o3-pro', 'Kling O3 Pro']]);
  expect(BAKEOFF_MODELS.map((m) => m.outputResolution)).toEqual(['1080p']);
});

test('estimates the cost of a thrift clip and of an 8 s staff clip', () => {
  const [kling] = BAKEOFF_MODELS;
  expect(estimateUsd(kling!.usdPerSecond, kling!.thrift!.durationSec)).toBe('0.5600');
  expect(estimateUsd(kling!.usdPerSecond, 8)).toBe('0.8960');
});

test('audio on takes the endpoint audio price, audio off or absent the stored price, an always-audio endpoint its stored price, and an endpoint without audio has none', () => {
  const kling = { endpoint: 'fal-ai/kling-video/o3/pro/reference-to-video', usdPerSecond: 0.112 };
  expect(usdPerSecondFor(kling, 'on')).toBe(0.14);
  expect(usdPerSecondFor(kling, 'off')).toBe(0.112);
  expect(usdPerSecondFor(kling, undefined)).toBe(0.112);
  expect(usdPerSecondFor({ endpoint: 'fal-ai/wan/v2.7/reference-to-video', usdPerSecond: 0.1 }, 'on')).toBe(0.1); // always makes sound (0060)
  expect(usdPerSecondFor({ endpoint: 'fal-ai/wan/v2.7/reference-to-video', usdPerSecond: 0.1 }, 'off')).toBe(0.1);
  expect(usdPerSecondFor({ endpoint: 'fal-ai/kling-video/o1/reference-to-video', usdPerSecond: 0.112 }, 'on')).toBeUndefined();
  expect(usdPerSecondFor({ endpoint: 'constructor', usdPerSecond: 0.1 }, 'on')).toBeUndefined();
});

test('the Seedance 2.5 1080p row keeps its own price with sound on (free on that endpoint), as the 720p row keeps its, and 5 s of it reserves $5.82', () => {
  const endpoint = 'bytedance/seedance-2.5/us/image-to-video';
  expect(usdPerSecondFor({ endpoint, usdPerSecond: 0.473 }, 'on')).toBe(0.473);
  expect(usdPerSecondFor({ endpoint, usdPerSecond: '1.1640' }, 'on')).toBe(1.164);
  expect(usdPerSecondFor({ endpoint, usdPerSecond: '1.1640' }, 'off')).toBe('1.1640');
  expect(estimateUsd(usdPerSecondFor({ endpoint, usdPerSecond: '1.1640' }, 'on')!, 5)).toBe('5.8200');
});

describe('Veo 3.1 Lite and Fast, H3 Max Turbo and Seedream 5.5 Edit (fal model pages, read 2026-11-26)', () => {
  const lite = { endpoint: 'fal-ai/veo3.1/lite/image-to-video', usdPerSecond: '0.0300' };
  const fast = { endpoint: 'fal-ai/veo3.1/fast/image-to-video', usdPerSecond: '0.1000' };

  test('a 4 s clip at 720p reserves $0.12 silent and $0.20 with sound on Lite, $0.40 and $0.60 on Fast', () => {
    expect(estimateUsd(usdPerSecondFor(lite, 'off')!, 4)).toBe('0.1200');
    expect(estimateUsd(usdPerSecondFor(lite, 'on')!, 4)).toBe('0.2000');
    expect(estimateUsd(usdPerSecondFor(fast, 'off')!, 4)).toBe('0.4000');
    expect(estimateUsd(usdPerSecondFor(fast, 'on')!, 4)).toBe('0.6000');
    expect(estimateUsd(usdPerSecondFor(lite, 'on')!, 8)).toBe('0.4000');
  });

  test('H3 Max Turbo always makes sound at its stored price, and 5 s costs $0.125 at 480p, $0.20 at 768p and $0.40 at 1080p', () => {
    const turbo = 'minimax/h3-max-turbo/image-to-video';
    expect(ALWAYS_AUDIO.has(turbo)).toBe(true);
    expect(usdPerSecondFor({ endpoint: turbo, usdPerSecond: '0.0250' }, 'on')).toBe('0.0250');
    expect(['0.0250', '0.0400', '0.0800'].map((usd) => estimateUsd(usdPerSecondFor({ endpoint: turbo, usdPerSecond: usd }, 'off')!, 5))).toEqual(['0.1250', '0.2000', '0.4000']);
  });

  test('Seedream 5.5 Edit: the row stores one input image ($0.042 at 1K, $0.0645 at 2K) and each further image adds $0.012', () => {
    const edit = 'bytedance/seedream/v5.5/edit';
    const row = { image_prices: { '1K': '0.042', '2K': '0.0645' }, thinking_levels: [], thinking_prices: null };
    const price = (res: '1K' | '2K', images: number) => (Number(imagePricesFor(row)[res]) + extraInputUsd(edit, images)).toFixed(4);
    expect([price('1K', 1), price('1K', 2), price('1K', 10), price('2K', 1), price('2K', 2)]).toEqual(['0.0420', '0.0540', '0.1500', '0.0645', '0.0765']);
  });
});

test('a model’s prompt limit is its own, never past the ceiling', () => {
  expect([promptLimit(2000), promptLimit(4096), promptLimit(50000)]).toEqual([2000, 4096, PROMPT_CEILING]);
  expect(PROMPT_CEILING).toBe(5000);
});

test('an image job is priced at its thinking level, the default (first) level when it names none, and at image_prices on a model without level prices', () => {
  const row = { image_prices: { '1K': '0.04' }, thinking_levels: ['minimal', 'medium', 'high'], thinking_prices: { minimal: { '1K': '0.05' }, high: { '1K': '0.0618' } } };
  expect(imagePricesFor(row, 'high')).toEqual({ '1K': '0.0618' });
  expect(imagePricesFor(row)).toEqual({ '1K': '0.05' });
  expect(imagePricesFor(row, 'medium')).toEqual(row.image_prices);
  expect(imagePricesFor(row, 'constructor')).toEqual(row.image_prices);
  expect(imagePricesFor({ ...row, thinking_levels: [], thinking_prices: null })).toEqual(row.image_prices);
});

test("GPT Image 2.5 has a price per quality: the row's at 'high' and when a job names none, fal's table at the others; another endpoint ignores the quality", () => {
  const row = { image_prices: { '1K': '0.065' }, thinking_levels: [], thinking_prices: null };
  for (const endpoint of ['openai/gpt-image-2.5/flare/edit', 'openai/gpt-image-2.5/sunburst/edit']) {
    const usd = (quality?: string) => imagePricesFor({ ...row, endpoint }, undefined, quality)['1K'];
    expect([usd(), usd('high'), usd('low'), usd('medium'), usd('auto'), usd('constructor')], endpoint).toEqual(['0.065', '0.065', '0.0182', '0.0255', '0.2231', '0.065']);
    expect([extraInputUsd(endpoint, 1), extraInputUsd(endpoint, 4)], endpoint).toEqual([0, 0.036]);
  }
  expect(imagePricesFor({ ...row, endpoint: 'openai/gpt-image-2/edit' }, undefined, 'auto')).toEqual(row.image_prices);
});

describe('Nano Banana 2.1 input images (1,120 tokens each, read 2026-11-20)', () => {
  test("Try On's 14 photos add 13 input images to the estimate on fal and on Vertex; one image adds nothing, and Pro adds nothing", () => {
    expect([extraInputUsd('google/nano-banana-2.1/edit', 14), extraInputUsd('gemini-nano-banana-2.1', 14), extraInputUsd('bytedance/seedream/v5/pro/edit', 4), extraInputUsd('google/nano-banana-3/edit', 14), extraInputUsd('gemini-nano-banana-3', 14)]).toEqual([0.0257, 0.0218, 0.0135, 0.0257, 0.0218]);
    expect([extraInputUsd('google/nano-banana-2.1/edit', 1), extraInputUsd('fal-ai/nano-banana-pro/edit', 14)]).toEqual([0, 0]);
  });
});

describe('a reference video prices the Run (fal model pages, read 2026-11-06)', () => {
  const bill = (endpoint: string, out: number, ref: number) => estimateUsd(usdPerSecondWithVideo(endpoint, 0.3024, out, ref), out);

  test('Seedance bills the input seconds too, at the lower video rate', () => {
    expect(bill('bytedance/seedance-2.0/us/reference-to-video', 8, 5)).toBe('2.4141'); // 0.1857 x (8 + 5)
    expect(bill('bytedance/seedance-2.5/us/reference-to-video', 10, 3)).toBe('3.6894'); // 0.2838 x (10 + 3)
  });

  test('Kling O3 bills the output seconds only, at $0.168 whatever the audio switch says', () => {
    expect(bill('fal-ai/kling-video/o3/pro/reference-to-video', 10, 15)).toBe('1.6800');
  });

  test('Gemini Omni 1.2 adds the input tokens of the reference, at most 5,792 a second at $1.50 per million (read 2026-12-25)', () => {
    expect(bill('google/gemini-omni-flash/v1.2/reference-to-video', 8, 5)).toBe('0.6986'); // 0.0819 x 8 + 0.008688 x 5
  });

  test('an endpoint that does not bill references keeps its own rate', () => {
    expect(usdPerSecondWithVideo('fal-ai/wan/v2.7/reference-to-video', 0.1, 8, 5)).toBe(0.1);
    expect(usdPerSecondWithVideo('constructor', 0.5, 8, 5)).toBe(0.5);
  });
});

describe('MiniMax H3 Max Reference bills reference images past 4,096 tokens (read 2026-12-24)', () => {
  const h3 = (images: ImageSize[]) => videoRunUsd('minimax/h3-max/reference-to-video', '0.0800', 5, images, 0);
  const many = (n: number, width: number | null, height: number | null) => Array.from({ length: n }, () => ({ width, height }));

  test("counts an image of unknown size as 9:16, fal's table for that shape: 1 and 2 free, then $0.02752, $0.064, $0.10048 and $0.2464 for nine", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => h3(many(n, null, null)))).toEqual(['0.4000', '0.4000', '0.4000', '0.4275', '0.4640', '0.5005', '0.6464']);
    expect(h3([null, null, null])).toBe('0.4275');
  });

  test("bills an image of known size by its shape, whatever its size or way up: fal's 1,024, 1,376, 1,824 and 2,560 tokens", () => {
    expect([h3(many(4, 1024, 1024)), h3(many(5, 2048, 2048)), h3(many(9, 800, 800))]).toEqual(['0.4000', '0.4205', '0.5024']); // fal's own example: $0.42048 with five squares
    expect([h3(many(4, 1600, 1200)), h3(many(4, 1200, 1600))]).toEqual(['0.4282', '0.4282']); // 4 x 1,376 - 4,096 = 1,408 tokens
    expect(h3(many(3, 1080, 1920))).toBe(h3(many(3, null, null)));
    expect(h3(many(3, 2500, 1000))).toBe('0.4717'); // 3 x 2,560 - 4,096 = 3,584 tokens
    expect(h3(many(3, 100000, 1))).toBe('0.4717'); // no shape past 5:2, which fal refuses
  });
});

describe('the other video endpoints and their input images (read 2026-12-25)', () => {
  test('Grok Imagine Reference adds $0.002 an image and Gemini Omni 1.2 1,120 tokens at $1.50 per million, whatever the size', () => {
    const usd = (endpoint: string, n: number) => videoRunUsd(endpoint, '0.0700', 6, Array.from({ length: n }, () => ({ width: 100, height: 300 })), 0);
    expect([0, 1, 7].map((n) => usd('xai/grok-imagine-video/reference-to-video', n))).toEqual(['0.4200', '0.4220', '0.4340']);
    for (const endpoint of ['google/gemini-omni-flash/v1.2/reference-to-video', 'gemini-omni-1.2-flash']) expect([0, 1, 9].map((n) => usd(endpoint, n)), endpoint).toEqual(['0.4200', '0.4217', '0.4351']);
  });

  test('no other endpoint charges for images, and a reference video is priced as before', () => {
    expect(videoRunUsd('minimax/h3-max/image-to-video', '0.0800', 5, Array(9).fill(null), 0)).toBe('0.4000');
    expect(videoRunUsd('constructor', '0.0800', 5, [null], 0)).toBe('0.4000');
    expect(videoRunUsd('bytedance/seedance-2.0/us/reference-to-video', 0.3024, 5, Array(4).fill(null), 5)).toBe('1.8570');
  });
});

describe('the Seedance token math at 720p, whatever the ratio', () => {
  // fal's schema gives no output size per ratio; its own limits text calls a 3:4 clip "~720p (834x1112)", about 0.93 Mpx, and the page's "$0.3024/second" fits 1280x720 (0.92 Mpx).
  // So "720p" is a pixel-area tier shared by every ratio (a 1:1 clip is 960x960 per Leonardo's Seedance 2.0 size table, https://docs.leonardo.ai/v1.0/docs/seedance-20), not a 720 px side: 720x720 would be 45% cheaper than the flat rate.
  const perSecond = (w: number, h: number) => (w * h * 24 * 0.014) / 1024 / 1000;

  test('1280x720, 720x1280, 834x1112 and 960x960 all land on the flat rate of the model page; 720x720 does not', () => {
    for (const [w, h] of [[1280, 720], [720, 1280], [834, 1112], [960, 960]] as const) expect(perSecond(w, h)).toBeCloseTo(0.3024, 2);
    expect(perSecond(720, 720)).toBeLessThan(0.18);
  });

  test('so the estimate is the same for 9:16, 1:1 and 16:9', () => {
    expect(estimateUsd(usdPerSecondWithVideo('bytedance/seedance-2.0/us/reference-to-video', 0.3024, 5, 5), 5)).toBe('1.8570');
  });
});
