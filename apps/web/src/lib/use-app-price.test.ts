import type { ImageModel } from '@/components/image-tools';
import { expect, test } from 'vitest';
import { appPrice } from './use-app-price';

const video = (id: string, usd: string, audio: string | null = null) => ({ id, label: id, estimateUsd: usd, audioEstimateUsd: audio });
const image = (id: string, prices: Record<string, string>, thinkingPrices: Record<string, Record<string, string>> = {}, qualityPrices: Record<string, Record<string, string>> = {}) =>
  ({ id, label: id, resolutions: Object.keys(prices), prices, extraImageUsd: 0.012, thinkingPrices, qualityPrices }) as unknown as ImageModel;

test('a video app is priced by the row of its pair the list offers, the dearer twin too, with the audio price when its audio is on', () => {
  const pair = { modelIds: ['tw-cheap', 'tw-dear'], inputCount: 1 };
  expect(appPrice('video', [video('other', '0.1000'), video('tw-dear', '1.5000', '2.0000')], pair)).toEqual({ label: 'tw-dear', usd: '1.5000' });
  expect(appPrice('video', [video('tw-dear', '1.5000', '2.0000')], { ...pair, audio: 'on' })).toEqual({ label: 'tw-dear', usd: '2.0000' });
  expect(appPrice('video', [video('tw-dear', '1.5000')], { ...pair, audio: 'on' })).toEqual({ label: 'tw-dear', usd: '1.5000' }); // no audio price: the clip's price
  expect(appPrice('video', [video('other', '0.1000')], pair)).toBeNull();
  expect(appPrice('video', [{ ...video('tw-dear', '1.5000'), noPeople: true }], pair)).toEqual({ label: 'tw-dear', usd: '1.5000', noPeople: true }); // the row that serves the Run, not its twin
});

test('an image app is priced at its resolution and thinking level, and an unpriced resolution is no price rather than $0.00', () => {
  const m = image('img', { '1K': '0.1500', '2K': '0.3000' }, { high: { '2K': '0.4000' } });
  expect(appPrice('image', [m], { modelIds: ['img'], inputCount: 1 })).toEqual({ label: 'img', usd: '0.1500' }); // no resolution: the first
  expect(appPrice('image', [m], { modelIds: ['img'], inputCount: 1, resolution: '2K' })).toEqual({ label: 'img', usd: '0.3000' });
  expect(appPrice('image', [m], { modelIds: ['img'], inputCount: 1, resolution: '2K', thinking: 'high' })).toEqual({ label: 'img', usd: '0.4000' });
  expect(appPrice('image', [m], { modelIds: ['img'], inputCount: 1, resolution: '4K' })).toBeNull();
});

test('an image app saved with a quality that has its own price shows that price, and the row’s price at another quality', () => {
  const m = image('gpt', { '1K': '0.0650' }, {}, { auto: { '1K': '0.2231' } });
  expect(appPrice('image', [m], { modelIds: ['gpt'], inputCount: 1, resolution: '1K', quality: 'auto' })).toEqual({ label: 'gpt', usd: '0.2231' });
  expect(appPrice('image', [m], { modelIds: ['gpt'], inputCount: 1, resolution: '1K', quality: 'high' })).toEqual({ label: 'gpt', usd: '0.0650' });
});

test('an image app with several inputs shows what each one after the first adds, as the server reserves it', () => {
  expect(appPrice('image', [image('img', { '1K': '0.0420' })], { modelIds: ['img'], inputCount: 3 })).toEqual({ label: 'img', usd: '0.0660' });
});
