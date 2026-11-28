// Dominant colours of a photo's pixels, for the "colours from a photo" chips in Product recolor.
// The idea is ported from PoseWear's palette.js (MIT, (c) 2026 PoseWear contributors): 16-step buckets, a centre bias and a saturation weight so the product's tones outrank a plain backdrop, then the heaviest shades that are not close to one already chosen.

export const PALETTE_SIZE = 5; // chips shown
const MIN_ALPHA = 128; // a pixel less opaque than this is a cut-out edge, not a colour
const MIN_DISTANCE = 44; // RGB distance under which two shades count as one colour

/** Up to PALETTE_SIZE colours as "#RRGGBB", the most dominant first, from RGBA bytes laid out row by row. */
export function dominantColors(data: ArrayLike<number>, width: number, height: number): string[] {
  const buckets = new Map<number, { w: number; r: number; g: number; b: number }>();
  for (let p = 0; p < width * height; p++) {
    const [r, g, b, a] = [data[p * 4]!, data[p * 4 + 1]!, data[p * 4 + 2]!, data[p * 4 + 3]!];
    if (a < MIN_ALPHA) continue;
    const x = (p % width) / width;
    const y = Math.floor(p / width) / height;
    const centre = x >= 0.15 && x <= 0.85 && y >= 0.1 && y <= 0.9 ? 1.8 : 0.25;
    const max = Math.max(r, g, b);
    const w = (0.35 + ((max - Math.min(r, g, b)) / (max || 1)) * 4.5) * centre;
    const key = [r, g, b].reduce((k, v) => (k << 8) | Math.min(240, Math.round(v / 16) * 16), 0);
    const cur = buckets.get(key) ?? { w: 0, r: 0, g: 0, b: 0 };
    buckets.set(key, { w: cur.w + w, r: cur.r + r * w, g: cur.g + g * w, b: cur.b + b * w });
  }
  const chosen: number[][] = [];
  for (const c of [...buckets.values()].sort((m, n) => n.w - m.w)) {
    const rgb = [c.r / c.w, c.g / c.w, c.b / c.w].map(Math.round);
    if (chosen.every((o) => Math.hypot(o[0]! - rgb[0]!, o[1]! - rgb[1]!, o[2]! - rgb[2]!) >= MIN_DISTANCE)) chosen.push(rgb);
    if (chosen.length === PALETTE_SIZE) break;
  }
  return chosen.map((rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase());
}

const SAMPLE = 64; // longest side the photo is shrunk to; a smaller photo is read as it is

/** The dominant colours of a photo file, read in the browser on a small canvas; throws when the file is not an image the browser can decode. */
export async function photoColors(file: File): Promise<string[]> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, SAMPLE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return dominantColors(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
}
