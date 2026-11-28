import { beforeEach, expect, test, vi } from 'vitest';
import { PREVIEW_KEY, previewsPaused, readPreviewChoice, restOnPoster, savePreviewChoice } from './preview-pause';

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});

test('with no choice the loops rest only under reduced motion; a stored choice wins either way', () => {
  expect(previewsPaused(null, false)).toBe(false);
  expect(previewsPaused(null, true)).toBe(true);
  expect(previewsPaused('playing', true)).toBe(false);
  expect(previewsPaused('paused', false)).toBe(true);
});

test('the choice is stored per device, and anything else in storage reads as no choice', () => {
  expect(readPreviewChoice()).toBeNull();
  savePreviewChoice('paused');
  expect(store.get(PREVIEW_KEY)).toBe('paused');
  expect(readPreviewChoice()).toBe('paused');
  for (const v of ['', '1', 'Paused']) {
    store.set(PREVIEW_KEY, v);
    expect(readPreviewChoice()).toBeNull();
  }
});

test('blocked storage neither throws nor loses the choice for the open page', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  });
  expect(readPreviewChoice()).toBeNull();
  expect(() => savePreviewChoice('playing')).not.toThrow();
});

test('a loop that has played is reloaded to its poster; one that never started is only paused', () => {
  const played = { pause: vi.fn(), load: vi.fn(), currentTime: 2.5 };
  restOnPoster(played as unknown as HTMLVideoElement);
  expect(played.pause).toHaveBeenCalled();
  expect(played.load).toHaveBeenCalled();
  const fresh = { pause: vi.fn(), load: vi.fn(), currentTime: 0 };
  restOnPoster(fresh as unknown as HTMLVideoElement);
  expect(fresh.load).not.toHaveBeenCalled();
});
