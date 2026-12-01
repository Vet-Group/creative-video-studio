import { describe, expect, test } from 'vitest';
import type { Chat } from './analysis/translate';
import { PROMPT_CEILING } from './models';
import { defaultVideoModel, nearestDuration, parseCast, parseStoryboard, rewriteScene, seamlessPrompt, STORYBOARD_ANCHOR, STORYBOARD_CAST_MAX, STORYBOARD_KEEP, type StoryboardModelRow, type StoryboardScene, storyboardImagePrompt, writeStoryboard } from './storyboard';

const scene = (n: number) => ({ vi: `Cảnh ${n}`, image: `Image ${n}`, motion: `Motion ${n}` });
const answer = (n: number) => JSON.stringify({ scenes: Array.from({ length: n }, (_, i) => scene(i + 1)) });
const input = { idea: 'A hoodie for cold mornings', aspect: '9:16', seconds: 5, product: 'Hoodie' };

describe('parseStoryboard', () => {
  test('accepts 3 to 5 scenes, plain or fenced, trimmed', () => {
    expect(parseStoryboard(answer(3))).toEqual([scene(1), scene(2), scene(3)]);
    expect(parseStoryboard('```json\n' + answer(5) + '\n```')).toHaveLength(5);
    expect(parseStoryboard(JSON.stringify({ scenes: [{ vi: ' a ', image: ' b ', motion: ' c ' }, scene(2), scene(3)] }))[0]).toEqual({ vi: 'a', image: 'b', motion: 'c' });
  });

  test('rejects 2 or 6 scenes, an empty field, Chinese script and non-JSON', () => {
    expect(() => parseStoryboard(answer(2))).toThrow('2 scenes, expected 3 to 5');
    expect(() => parseStoryboard(answer(6))).toThrow('6 scenes, expected 3 to 5');
    expect(() => parseStoryboard(JSON.stringify({ scenes: [{ ...scene(1), motion: ' ' }, scene(2), scene(3)] }))).toThrow('empty field');
    expect(() => parseStoryboard(JSON.stringify({ scenes: [{ ...scene(1), vi: '商品展示' }, scene(2), scene(3)] }))).toThrow('not Vietnamese');
    expect(() => parseStoryboard('Here are your scenes: ...')).toThrow('not JSON');
    expect(() => parseStoryboard('{"shots":[]}')).toThrow('no scenes');
  });

  test('cuts an over-long Vietnamese reading to 200 characters', () => {
    expect(parseStoryboard(JSON.stringify({ scenes: [{ ...scene(1), vi: 'a'.repeat(300) }, scene(2), scene(3)] }))[0]!.vi).toHaveLength(200);
  });
});

describe('writing', () => {
  test('a whole board gets fresh keys and no redos; the writer sees the idea, length and product', async () => {
    const asked: string[] = [];
    const chat: Chat = async (_s, user) => (asked.push(user), { text: answer(3), costUsd: 0.002 });
    const scenes = await writeStoryboard(input, chat);
    expect(scenes.map(({ vi, redos }) => [vi, redos])).toEqual([['Cảnh 1', 0], ['Cảnh 2', 0], ['Cảnh 3', 0]]);
    expect(new Set(scenes.map((s) => s.key)).size).toBe(3);
    expect(JSON.parse(asked[0]!)).toEqual({ idea: input.idea, aspect: '9:16', seconds: 5, product: 'Hoodie' });
  });

  test('a rewrite replaces one scene, keeps its key, jobs and redos, and marks an image made from the old prompt stale', async () => {
    const board: StoryboardScene[] = [
      { ...scene(1), key: 'k1', redos: 2, imageJobId: 'img-1' },
      { ...scene(2), key: 'k2', redos: 0 },
    ];
    const chat: Chat = async (_s, user) => {
      expect(JSON.parse(user)).toMatchObject({ rewrite: 0, scenes: [scene(1), scene(2)], product: 'the product' });
      return { text: JSON.stringify({ scenes: [scene(9)] }), costUsd: null };
    };
    const out = await rewriteScene({ ...input, product: null }, board, 0, chat);
    expect(out).toEqual([{ ...scene(9), key: 'k1', redos: 2, imageJobId: 'img-1', stale: true }, board[1]]);
    expect((await rewriteScene(input, board, 1, async () => ({ text: JSON.stringify({ scenes: [scene(8)] }), costUsd: null })))[1]).toEqual({ ...scene(8), key: 'k2', redos: 0 });
    await expect(rewriteScene(input, board, 0, async () => ({ text: answer(3), costUsd: null }))).rejects.toThrow('3 scenes, expected 1');
  });

  test('the keep line is appended by code to every image prompt', () => {
    expect(storyboardImagePrompt({ image: ' A hoodie on a bench. ' })).toBe(`A hoodie on a bench. ${STORYBOARD_KEEP}`);
    expect(STORYBOARD_KEEP).not.toMatch(/no faces/i);
  });

  test('the cast line goes into every image prompt as written, and the anchor line only into a scene sent with scene 1’s still', () => {
    const cast = 'A woman in her 20s with short black hair, jeans; a sunlit city street.';
    expect(storyboardImagePrompt({ image: 'A hoodie on a bench.', cast: ` ${cast} ` })).toBe(`A hoodie on a bench. ${cast} ${STORYBOARD_KEEP}`);
    expect(storyboardImagePrompt({ image: 'A hoodie on a bench.', cast }, true)).toBe(`A hoodie on a bench. ${cast} ${STORYBOARD_KEEP} ${STORYBOARD_ANCHOR}`);
    expect(storyboardImagePrompt({ image: 'A hoodie on a bench.', cast: '' }, true)).toBe(`A hoodie on a bench. ${STORYBOARD_KEEP} ${STORYBOARD_ANCHOR}`);
    expect(STORYBOARD_ANCHOR).toMatch(/image 2.*image 1/);
    // scene 1's still can carry a wrong product; the product comes from the photo, never from image 2
    expect(STORYBOARD_ANCHOR).toMatch(/other clothes.*even where it looks different in image 2/);
    expect(STORYBOARD_KEEP).toMatch(/a plain product stays plain/);
  });

  test('a whole board keeps the writer’s cast on every scene; a rewrite hands the writer the cast and keeps it', async () => {
    let system = '';
    const cast = 'A man in his 30s with a beard, grey trousers; a cosy cabin interior.';
    const scenes = await writeStoryboard(input, async (s) => ((system = s), { text: JSON.stringify({ cast, scenes: [scene(1), scene(2), scene(3)] }), costUsd: null }));
    expect(scenes.map((s) => s.cast)).toEqual([cast, cast, cast]);
    expect(system).toMatch(/"cast"/);
    expect(system).toMatch(/settles before the end/);
    expect(system).toMatch(/one clear camera move/);
    expect(system).toMatch(/no coat, jacket or other layer over it/);
    const out = await rewriteScene(input, scenes, 1, async (_s, user) => {
      expect(JSON.parse(user)).toMatchObject({ cast, rewrite: 1 });
      return { text: JSON.stringify({ scenes: [scene(7)] }), costUsd: null };
    });
    expect(out[1]).toMatchObject({ ...scene(7), cast });
  });
});

describe('parseCast', () => {
  test('reads the cast line trimmed and cut to its limit; none, a non-string or Chinese script is an empty line', () => {
    expect(parseCast(JSON.stringify({ cast: ' A teen girl, red scarf; a snowy park. ', scenes: [] }))).toBe('A teen girl, red scarf; a snowy park.');
    expect(parseCast('```json\n' + JSON.stringify({ cast: 'x'.repeat(500) }) + '\n```')).toHaveLength(STORYBOARD_CAST_MAX);
    expect(parseCast(answer(3))).toBe('');
    expect(parseCast(JSON.stringify({ cast: 42 }))).toBe('');
    expect(parseCast(JSON.stringify({ cast: '一位女士' }))).toBe('');
  });
});

describe('nearestDuration', () => {
  test('picks the supported length nearest 5 s, ties to the longer', () => {
    expect(nearestDuration([4, 6, 8], 5)).toBe(6);
    expect(nearestDuration([5, 10], 5)).toBe(5);
    expect(nearestDuration([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])).toBe(5);
    expect(nearestDuration([8])).toBe(8);
    expect(nearestDuration([])).toBeUndefined();
  });
});

describe('defaultVideoModel', () => {
  // The rows as migrations 0015, 0073, 0074 and 0120 price them.
  const turbo480: StoryboardModelRow = { id: 'minimax-h3-max-turbo-480p', provider: 'fal', endpoint: 'minimax/h3-max-turbo/image-to-video', ratios: ['9:16', '1:1'], durationsSec: [5, 6, 8, 10, 15], maxImages: 1, usdPerSecond: 0.025 };
  const turbo768: StoryboardModelRow = { ...turbo480, id: 'minimax-h3-max-turbo', usdPerSecond: 0.04 };
  const veoLite: StoryboardModelRow = { id: 'veo-3.1-lite', provider: 'fal', endpoint: 'fal-ai/veo3.1/lite/image-to-video', ratios: ['9:16', '16:9'], durationsSec: [4, 6, 8], maxImages: 1, usdPerSecond: '0.0300' };
  const kling: StoryboardModelRow = { id: 'kling-2.5-turbo', provider: 'fal', endpoint: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video', ratios: ['9:16', '1:1'], durationsSec: [5, 10], maxImages: 1, usdPerSecond: 0.07 };
  const omniVertex: StoryboardModelRow = { id: 'gemini-omni-1.2-flash-vertex', provider: 'vertex', endpoint: 'gemini-omni-1.2-flash', ratios: ['9:16', '16:9'], durationsSec: [3, 4, 5, 6, 8, 10, 15], maxImages: 3, usdPerSecond: 0.0695 };
  // fal's Omni image-to-video is Vertex's fallback twin, not a sound row: it is reached only as the silent fallback.
  const omniFal: StoryboardModelRow = { id: 'gemini-omni-flash', provider: 'fal', endpoint: 'google/gemini-omni-flash/v1.2/image-to-video', ratios: ['9:16', '16:9'], durationsSec: [3, 5, 8, 15], maxImages: 3, usdPerSecond: 0.0819 };
  const ref480: StoryboardModelRow = { id: 'minimax-h3-max-reference-480p', provider: 'fal', endpoint: 'minimax/h3-max/reference-to-video', ratios: ['9:16', '1:1', '16:9'], durationsSec: [5, 6, 8, 10, 15], maxImages: 9, usdPerSecond: '0.0500' };
  const all = [kling, omniVertex, veoLite, turbo768, turbo480, omniFal];

  test('a 16:9 board starts on Veo 3.1 Lite even with a cheaper sound row, and on the cheapest one when Veo Lite is off or locked', () => {
    expect(defaultVideoModel([ref480, veoLite, omniVertex], '16:9')?.id).toBe('veo-3.1-lite'); // $0.30 against Reference 480p's $0.25
    expect(defaultVideoModel([ref480, veoLite], '9:16')?.id).toBe('minimax-h3-max-reference-480p'); // only 16:9 has a preference
    expect(defaultVideoModel([ref480, omniVertex], '16:9')?.id).toBe('minimax-h3-max-reference-480p');
    expect(defaultVideoModel([ref480, veoLite], '16:9', (m) => m.id === 'veo-3.1-lite')?.id).toBe('minimax-h3-max-reference-480p');
  });

  test('picks the cheapest clip with sound per aspect', () => {
    expect(defaultVideoModel(all, '9:16')?.id).toBe('minimax-h3-max-turbo-480p'); // $0.125 against Veo Lite's $0.30
    expect(defaultVideoModel(all, '1:1')?.id).toBe('minimax-h3-max-turbo-480p');
    expect(defaultVideoModel(all, '16:9')?.id).toBe('veo-3.1-lite'); // 6 s with sound $0.30 against Omni's $0.3475
    expect(defaultVideoModel([omniVertex, veoLite], '16:9')?.id).toBe('veo-3.1-lite');
    expect(defaultVideoModel([omniVertex], '16:9')?.id).toBe('gemini-omni-1.2-flash-vertex');
  });

  test('falls back to the cheapest row offering the aspect when none makes sound, and to nothing when none offers it', () => {
    expect(defaultVideoModel([kling], '1:1')?.id).toBe('kling-2.5-turbo');
    expect(defaultVideoModel([omniFal, kling], '16:9')?.id).toBe('gemini-omni-flash');
    expect(defaultVideoModel([kling], '16:9')).toBeUndefined();
    expect(defaultVideoModel([{ ...turbo480, maxImages: 0 }], '9:16')).toBeUndefined(); // a scene clip needs its image
  });

  test('skips a sound row the credit gate locks, with the clip estimate it is asked about', () => {
    const asked: [string, string][] = [];
    const locked = (m: StoryboardModelRow, usd: string) => (asked.push([m.id, usd]), m.id === 'veo-3.1-lite');
    expect(defaultVideoModel([omniVertex, veoLite], '16:9', locked)?.id).toBe('gemini-omni-1.2-flash-vertex');
    expect(asked).toEqual([['gemini-omni-1.2-flash-vertex', '0.3475'], ['veo-3.1-lite', '0.3000']]);
  });
});

describe('seamlessPrompt', () => {
  test('puts each scene’s motion on one line, in order, its own line breaks folded, each cut so five of the longest fit the 5,000-character prompt', () => {
    expect(seamlessPrompt(['Slow push-in\non the hoodie.', '  Pan left. ', 'Hold.'])).toBe('Slow push-in on the hoodie.\nPan left.\nHold.');
    const long = seamlessPrompt(Array(5).fill('x'.repeat(1000)));
    expect(long.split('\n').map((l) => l.length)).toEqual(Array(5).fill(999));
    expect(long.length).toBeLessThanOrEqual(PROMPT_CEILING);
  });
});
