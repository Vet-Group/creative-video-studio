import { expect, test } from 'vitest';
import { twinEstimate } from './model-twins';

const twin = { endpoint: 'gemini-3-pro-image', usd_per_second: null, image_prices: { '1K': '0.134', '2K': '0.134', '4K': '0.24' }, thinking_levels: [], thinking_prices: null };

test("prices a rerun on a twin as POST /api/jobs estimates it: a seamless pattern at its three calls, another image at one, null for a resolution the twin lacks", () => {
  const job = (feature: string, resolution: string) => ({ feature, params: { resolution }, duration_s: 0, inputs: 1 });
  expect(twinEstimate(twin, job('seamless_pattern', '1K'))).toBe('0.4020');
  expect(twinEstimate(twin, job('try_on', '1K'))).toBe('0.1340');
  expect(twinEstimate({ ...twin, image_prices: { '1K': '0.134' } }, job('seamless_pattern', '2K'))).toBeNull();
});
