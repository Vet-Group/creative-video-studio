import { expect, test } from 'vitest';
import { twinEstimate } from './model-twins';

const twin = { endpoint: 'gemini-3-pro-image', usd_per_second: null, image_prices: { '1K': '0.134', '2K': '0.134', '4K': '0.24' }, thinking_levels: [], thinking_prices: null };

test("prices a rerun on a twin as POST /api/jobs estimates it: a seamless pattern at two images, another image at one, null for a resolution the twin lacks", () => {
  const job = (feature: string, resolution: string) => ({ feature, params: { resolution }, duration_s: 0, images: [null] });
  expect(twinEstimate(twin, job('seamless_pattern', '1K'))).toBe('0.2680');
  expect(twinEstimate(twin, job('try_on', '1K'))).toBe('0.1340');
  expect(twinEstimate({ ...twin, image_prices: { '1K': '0.134' } }, job('seamless_pattern', '2K'))).toBeNull();
});

test('prices a rerun on MiniMax H3 Reference with its reference image fee, or the retry would be refused as out of date', () => {
  const h3 = { ...twin, endpoint: 'minimax/h3-max/reference-to-video', usd_per_second: '0.0800', image_prices: null };
  const job = (n: number, params: Record<string, string> = {}, side: number | null = null) => ({ feature: 'video', params, duration_s: 5, images: Array.from({ length: n }, () => ({ width: side, height: side })) });
  expect([twinEstimate(h3, job(2)), twinEstimate(h3, job(4)), twinEstimate(h3, job(3, { endAssetId: 'end' }))]).toEqual(['0.4000', '0.4640', '0.4640']);
  expect(twinEstimate(h3, job(4, {}, 900))).toBe('0.4000'); // four squares are free
});

test('prices a rerun on a twin at the quality the job named, as POST /api/jobs does', () => {
  const gpt = { ...twin, endpoint: 'openai/gpt-image-2.5/flare/edit', image_prices: { '1K': '0.065' } };
  const job = (params: Record<string, string>) => ({ feature: 'image', params: { resolution: '1K', ...params }, duration_s: 0, images: [null] });
  expect([twinEstimate(gpt, job({})), twinEstimate(gpt, job({ quality: 'auto' }))]).toEqual(['0.0650', '0.2231']);
});
