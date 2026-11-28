import { describe, expect, it } from 'vitest';
import { dominantColors } from './palette';

// A w × h image whose pixel at (x, y) is pixel(x, y), as RGBA bytes.
const image = (w: number, h: number, pixel: (x: number, y: number) => number[]) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => pixel((i >> 2) % w, Math.floor(i / 4 / w))[i % 4]!);
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

describe('dominantColors', () => {
  it('gives the two colours of a two-colour image', () => {
    const data = image(20, 20, (x) => (x < 10 ? [200, 30, 30, 255] : [30, 60, 200, 255]));
    expect(dominantColors(data, 20, 20).sort()).toEqual(['#1E3CC8', '#C81E1E']);
  });

  it('merges similar shades into one colour', () => {
    const data = image(20, 20, (x, y) => ((x + y) % 2 ? [200, 30, 30, 255] : [212, 40, 22, 255]));
    const found = dominantColors(data, 20, 20);
    expect(found).toHaveLength(1);
    channels(found[0]!).forEach((v, i) => expect(Math.abs(v - [206, 35, 26][i]!)).toBeLessThanOrEqual(8));
  });

  it('skips transparent pixels', () => {
    const data = image(20, 20, (x) => (x < 10 ? [0, 255, 0, 0] : [30, 60, 200, 255]));
    expect(dominantColors(data, 20, 20)).toEqual(['#1E3CC8']);
  });

  it('gives nothing for an empty or fully transparent image', () => {
    expect(dominantColors([], 0, 0)).toEqual([]);
    expect(dominantColors(image(4, 4, () => [9, 9, 9, 0]), 4, 4)).toEqual([]);
  });

  it('gives at most five colours', () => {
    const data = image(70, 10, (x) => [Math.floor(x / 10) * 36, 0, 255 - Math.floor(x / 10) * 36, 255]);
    expect(dominantColors(data, 70, 10)).toHaveLength(5);
  });
});
