// Puts a seller's real design on an AI product scene whose print area the model painted chroma-key green, so the print is the file itself.
// The green area gives the mask; its green channel gives the shading (multiply) and the folds (a small displacement); the design is never redrawn.
import type { ImageProvider, ImageProviderJob, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import sharp from 'sharp';

/** How the print area is mapped: a quad (canvas, a t-shirt's chest) or an ellipse (a round rug seen in perspective). */
export type PrintShape = 'quad' | 'ellipse';

export interface PrintTrueOptions {
  shape: PrintShape;
  /** Pixels the fabric's folds push the print by at most (0 for a hard surface). */
  displace?: number;
}

/** The share of the picture a green area must cover to be taken as the print area. */
export const MIN_AREA = 0.01;
/** The largest scene or design sharp decodes here (the web app's upload limit), so a huge file fails instead of taking the worker's memory. */
const MAX_INPUT_PIXELS = 40_000_000;

type Raw = { data: Buffer; width: number; height: number };

/** A pixel is the key when its green clearly beats red and blue. */
const isKey = (r: number, g: number, b: number): boolean => g > 50 && g - Math.max(r, b) > 40;
/** The painted key itself, far greener than a plant or a green object in the scene. */
const PURE = 100;
/** A pure-key area this share of the largest one is the same print area split by a fold or a deep shadow, so it is printed too. */
const SPLIT = 0.05;
/** A hole this share of the area is a highlight or a shadow on it; a bigger one is something standing on it (a table on the rug), which keeps its own pixels. */
const HOLE = 0.05;

/** Labels the 4-connected areas where `inside` holds; returns each pixel's label (0 = none) and each label's pixel list's size and summed purity. */
function components(n: number, width: number, inside: (i: number) => boolean, purity: (i: number) => number) {
  const label = new Int32Array(n);
  const queue = new Int32Array(n);
  const sizes: number[] = [0], pure: number[] = [0];
  for (let s = 0; s < n; s++) {
    if (label[s] || !inside(s)) continue;
    const id = sizes.length;
    let head = 0, tail = 0, size = 0, sum = 0;
    queue[tail++] = s;
    label[s] = id;
    while (head < tail) {
      const p = queue[head++]!;
      size++;
      sum += purity(p);
      const x = p % width;
      const visit = (q: number) => { if (!label[q] && inside(q)) { label[q] = id; queue[tail++] = q; } };
      if (p >= width) visit(p - width);
      if (p < n - width) visit(p + width);
      if (x > 0) visit(p - 1);
      if (x < width - 1) visit(p + 1);
    }
    sizes.push(size);
    pure.push(sum / size);
  }
  return { label, sizes, pure };
}

/**
 * The print area as 0/1 per pixel: the largest 4-connected key area, with any other area of painted key at least SPLIT of its size (the same area cut by a fold), and the
 * small holes in it (highlights, deep shadows) filled.
 */
export function keyMask({ data, width, height }: Raw): Uint8Array {
  const n = width * height;
  const purity = (i: number) => data[i * 3 + 1]! - Math.max(data[i * 3]!, data[i * 3 + 2]!);
  const key = components(n, width, (i) => isKey(data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!), purity);
  // The largest area of painted key; a plant or a green object bigger than it is not the print area. A scene with no painted key falls back to its largest green area.
  let best = 0;
  for (let id = 1; id < key.sizes.length; id++) if (key.pure[id]! >= PURE && key.sizes[id]! > key.sizes[best]!) best = id;
  if (!best) for (let id = 1; id < key.sizes.length; id++) if (key.sizes[id]! > key.sizes[best]!) best = id;
  const mask = new Uint8Array(n);
  if (!best) return mask;
  const kept = key.sizes.map((size, id) => id === best || (size >= SPLIT * key.sizes[best]! && key.pure[id]! >= PURE));
  let area = 0;
  for (let i = 0; i < n; i++) if (kept[key.label[i]!] && key.label[i]) { mask[i] = 1; area++; }
  // Holes: areas outside the mask that the picture's border cannot reach; only the small ones are part of the print area.
  const holes = components(n, width, (i) => !mask[i], () => 0);
  const open = new Set<number>();
  for (let x = 0; x < width; x++) { open.add(holes.label[x]!); open.add(holes.label[n - width + x]!); }
  for (let y = 0; y < height; y++) { open.add(holes.label[y * width]!); open.add(holes.label[y * width + width - 1]!); }
  for (let i = 0; i < n; i++) {
    const h = holes.label[i]!;
    if (h && !open.has(h) && holes.sizes[h]! < HOLE * area) mask[i] = 1;
  }
  return mask;
}

/** Whether painted key the mask left out covers more than 0.3% of the picture: printing would deliver a picture with a green patch. */
export function keyLeftOut({ data, width, height }: Raw, mask: Uint8Array): boolean {
  let left = 0;
  for (let i = 0; i < width * height; i++) if (!mask[i] && data[i * 3 + 1]! > 150 && data[i * 3 + 1]! - Math.max(data[i * 3]!, data[i * 3 + 2]!) >= PURE) left++;
  return left > 0.003 * width * height;
}

type Pt = [number, number];
type Mat3 = [number, number, number, number, number, number, number, number, number];

/** The homography from the unit square (0,0) (1,0) (1,1) (0,1) to the quad TL TR BR BL (Heckbert's closed form). */
function squareToQuad([p0, p1, p2, p3]: [Pt, Pt, Pt, Pt]): Mat3 {
  const [x0, y0] = p0, [x1, y1] = p1, [x2, y2] = p2, [x3, y3] = p3;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return [x1 - x0, x2 - x1, x0, y1 - y0, y2 - y1, y0, 0, 0, 1];
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** The mask's four corners: the points farthest along the two diagonals each way. */
export function quadCorners(mask: Uint8Array, width: number): [Pt, Pt, Pt, Pt] {
  let tl: Pt = [0, 0], tr: Pt = [0, 0], br: Pt = [0, 0], bl: Pt = [0, 0];
  let mTl = Infinity, mTr = -Infinity, mBr = -Infinity, mBl = -Infinity;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = (i - x) / width;
    if (x + y < mTl) { mTl = x + y; tl = [x, y]; }
    if (x - y > mTr) { mTr = x - y; tr = [x, y]; }
    if (x + y > mBr) { mBr = x + y; br = [x, y]; }
    if (y - x > mBl) { mBl = y - x; bl = [x, y]; }
  }
  return [tl, tr, br, bl];
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Maps an output pixel to the print area's (u, v) in [0, 1], with the area's real width over height. */
export function areaMapping(mask: Uint8Array, width: number, shape: PrintShape): { map: (x: number, y: number) => Pt; aspect: number } {
  if (shape === 'quad') {
    const q = quadCorners(mask, width);
    // The corners must span the area: a rotated area (a diamond) gives repeated corners and a homography of NaNs.
    let count = 0;
    for (let i = 0; i < mask.length; i++) count += mask[i]!;
    const quadArea = Math.abs(q.reduce((s, p, k) => s + p[0] * q[(k + 1) % 4]![1] - q[(k + 1) % 4]![0] * p[1], 0)) / 2;
    if (quadArea < 0.8 * count) throw new Error('the green print area has no clear four corners');
    const inv = invert(squareToQuad(q));
    const aspect = (dist(q[0], q[1]) + dist(q[3], q[2])) / (dist(q[0], q[3]) + dist(q[1], q[2]));
    return {
      aspect,
      map: (x, y) => {
        const w = inv[6] * x + inv[7] * y + inv[8];
        return [(inv[0] * x + inv[1] * y + inv[2]) / w, (inv[3] * x + inv[4] * y + inv[5]) / w];
      },
    };
  }
  // An ellipse: the mask's moments give its center and axes.
  let n = 0, mx = 0, my = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { n++; mx += i % width; my += Math.floor(i / width); }
  mx /= n; my /= n;
  let cxx = 0, cyy = 0, cxy = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const dx = (i % width) - mx, dy = Math.floor(i / width) - my;
    cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
  }
  cxx /= n; cyy /= n; cxy /= n;
  const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  // The axis nearer horizontal reads left to right, the other top to bottom; a filled ellipse's variance along an axis is (semi-axis)^2 / 4.
  let e1: Pt = Math.abs(cxy) > 1e-9 ? [l1 - cyy, cxy] : cxx >= cyy ? [1, 0] : [0, 1];
  const len = Math.hypot(e1[0], e1[1]);
  e1 = [e1[0] / len, e1[1] / len];
  let e2: Pt = [-e1[1], e1[0]];
  let a1 = 2 * Math.sqrt(l1), a2 = 2 * Math.sqrt(Math.max(l2, 1e-9));
  if (Math.abs(e1[0]) < Math.abs(e2[0])) { [e1, e2] = [e2, e1]; [a1, a2] = [a2, a1]; }
  if (e1[0] < 0) e1 = [-e1[0], -e1[1]];
  if (e2[1] < 0) e2 = [-e2[0], -e2[1]];
  return {
    aspect: 1,
    map: (x, y) => {
      const dx = x - mx, dy = y - my;
      return [((dx * e1[0] + dy * e1[1]) / a1 + 1) / 2, ((dx * e2[0] + dy * e2[1]) / a2 + 1) / 2];
    },
  };
}

/** The design's (u, v) for the area's, fitting the whole design in the area at its own proportions (centered, never stretched or cropped). */
export function containUv([u, v]: Pt, areaAspect: number, designAspect: number): Pt {
  return designAspect > areaAspect ? [u, 0.5 + (v - 0.5) * (designAspect / areaAspect)] : [0.5 + (u - 0.5) * (areaAspect / designAspect), v];
}

function sample(d: Raw & { channels: number }, u: number, v: number, out: number[]): boolean {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return false; // also refuses NaN
  const fx = u * (d.width - 1), fy = v * (d.height - 1);
  const x = Math.floor(fx), y = Math.floor(fy), ax = fx - x, ay = fy - y;
  const x2 = Math.min(x + 1, d.width - 1), y2 = Math.min(y + 1, d.height - 1);
  for (let c = 0; c < d.channels; c++) {
    const p = (yy: number, xx: number) => d.data[(yy * d.width + xx) * d.channels + c]!;
    out[c] = (p(y, x) * (1 - ax) + p(y, x2) * ax) * (1 - ay) + (p(y2, x) * (1 - ax) + p(y2, x2) * ax) * ay;
  }
  return true;
}

/** The scene with the design printed in its green area, as a PNG. Throws when the scene has no green area big enough. */
export async function printTrue(scene: Buffer, design: Buffer, { shape, displace = 0 }: PrintTrueOptions): Promise<Buffer> {
  const s = await sharp(scene, { limitInputPixels: MAX_INPUT_PIXELS }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw: Raw = { data: s.data, width: s.info.width, height: s.info.height };
  const { width, height } = raw;
  const n = width * height;
  const mask = keyMask(raw);
  let area = 0, x0 = width, x1 = 0, y0 = height, y1 = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    area++;
    const x = i % width, y = (i - x) / width;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (area < MIN_AREA * n) throw new Error('the scene has no green print area');
  if (keyLeftOut(raw, mask)) throw new Error('part of the green print area is cut off from the rest');
  // The design at about the area's own size, upright (EXIF), resized by sharp (filtered and alpha-aware), so fine lines survive and a huge print file costs no memory.
  const side = Math.ceil(Math.max(x1 - x0, y1 - y0) * 1.5) + 1;
  const dd = await sharp(design, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize(side, side, { fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Premultiplied, so sampling between an opaque pixel and a transparent one does not pull in the transparent pixel's hidden colour (a dark fringe).
  for (let i = 0; i < dd.data.length; i += 4) for (let c = 0; c < 3; c++) dd.data[i + c] = Math.round((dd.data[i + c]! * dd.data[i + 3]!) / 255);
  const d = { data: dd.data, width: dd.info.width, height: dd.info.height, channels: 4 };
  const { map, aspect: measured } = areaMapping(mask, width, shape);
  const designAspect = d.width / d.height;
  // The scene was asked for a print area in the design's proportions: a quad measured within 20% of them is that area seen in some perspective, so the design fills it.
  const aspect = shape === 'quad' && Math.abs(Math.log(measured / designAspect)) < Math.log(1.2) ? designAspect : measured;
  const nearMask = (x: number, y: number) => {
    for (let yy = Math.max(0, y - 2); yy <= Math.min(height - 1, y + 2); yy++)
      for (let xx = Math.max(0, x - 2); xx <= Math.min(width - 1, x + 2); xx++) if (mask[yy * width + xx]) return true;
    return false;
  };

  // Shading from the green channel, normalized to the area's bright end so a mid green reads as a lit white surface.
  const greens: number[] = [];
  for (let i = 0; i < n; i += 7) if (mask[i]) greens.push(raw.data[i * 3 + 1]!);
  greens.sort((a, b) => a - b);
  const bright = Math.max(1, greens[Math.floor(greens.length * 0.9)] ?? 255);
  const blur = displace > 0 ? await sharp(raw.data, { raw: { width, height, channels: 3 } }).extractChannel(1).blur(3).raw().toBuffer() : undefined;
  // Soft edge: the mask's 3x3 mean.
  const alpha = new Float32Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let sum = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < height && xx >= 0 && xx < width) { sum += mask[yy * width + xx]!; cnt++; }
        }
      alpha[y * width + x] = sum / cnt;
    }

  const out = Buffer.from(raw.data);
  const px = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const r = raw.data[i * 3]!, g = raw.data[i * 3 + 1]!, b = raw.data[i * 3 + 2]!;
    const a = alpha[i]!;
    const x = i % width, y = (i - x) / width;
    if (a === 0) {
      // Green spill on the rim just outside the area (2 px); green elsewhere in the scene stays.
      if (g > Math.max(r, b) && nearMask(x, y)) out[i * 3 + 1] = Math.max(r, b);
      continue;
    }
    let sx = x, sy = y;
    if (blur) {
      const at = (xx: number, yy: number) => blur[Math.min(height - 1, Math.max(0, yy)) * width + Math.min(width - 1, Math.max(0, xx))]!;
      sx += ((at(x + 1, y) - at(x - 1, y)) / 255) * displace * 4;
      sy += ((at(x, y + 1) - at(x, y - 1)) / 255) * displace * 4;
    }
    const [du, dv] = containUv(map(sx, sy), aspect, designAspect);
    // The base under a transparent or missing design is the white product.
    let pr = 255, pg = 255, pb = 255;
    if (sample(d, du, dv, px)) {
      const da = px[3]! / 255;
      pr = px[0]! + 255 * (1 - da); pg = px[1]! + 255 * (1 - da); pb = px[2]! + 255 * (1 - da); // premultiplied over the white product
    }
    const shade = Math.min(1.08, g / bright);
    // Where the green washed out to white (a gloss highlight), the highlight stays over the print.
    const spec = Math.max(0, Math.min(1, (Math.min(r, b) - 70) / 150));
    const mix = (c: number) => { const m = Math.min(255, c * shade); return m + (255 - m) * spec; };
    out[i * 3] = Math.round(mix(pr) * a + r * (1 - a));
    out[i * 3 + 1] = Math.round(mix(pg) * a + Math.max(r, b) * (1 - a));
    out[i * 3 + 2] = Math.round(mix(pb) * a + b * (1 - a));
  }
  return sharp(out, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

const KEY = "a flat, solid chroma-key green (pure #00FF00), with no pattern, text or logo, but still showing the material's real texture, light and shadows";

/** The design's proportions in words, for the print area the model draws (the nearest of the common print ratios). */
export function areaWords(aspect: number): string {
  if (Math.abs(Math.log(aspect)) < 0.08) return 'square';
  const ratios: [number, number][] = [[5, 4], [4, 3], [3, 2], [2, 1], [3, 1]];
  const wide = aspect >= 1 ? aspect : 1 / aspect;
  const [a, b] = ratios.reduce((best, r) => (Math.abs(Math.log(r[0] / r[1] / wide)) < Math.abs(Math.log(best[0] / best[1] / wide)) ? r : best));
  return aspect >= 1 ? `${a}:${b} landscape` : `${b}:${a} portrait`;
}

/**
 * The mockup pack's products printed this way (owner-approved spike, 2026-12-05): the shape of their print area and the scene the model draws with that area green, given
 * the design's proportions in words. The ornament and the blanket stay drawn by the model: a glass ball's reflections and a draped blanket's folds are beyond a flat warp.
 */
export const PRINT_TRUE_PRODUCTS: Record<string, PrintTrueOptions & { scene: (area: string) => string }> = {
  'round-rug': {
    shape: 'ellipse',
    scene: () => `A realistic product photo of a round rug lying flat on a wooden floor in a cozy living room, seen from slightly above, with nothing standing or lying on the rug. The whole round face of the rug is ${KEY}; only its thin edge binding is white.`,
  },
  canvas: {
    shape: 'quad',
    scene: (area) => `A realistic product photo of a ${area} stretched canvas print hanging on a plain wall above a console table in soft natural light, with nothing in front of it. The whole front face of the canvas is ${KEY}; its sides are white.`,
  },
  tshirt: {
    shape: 'quad',
    displace: 3,
    scene: (area) =>
      `A realistic product photo of a white crewneck t-shirt laid flat on a plain light surface, photographed from directly above. A large ${area} print area on the center of the chest is ${KEY}, following the fabric's folds and wrinkles; the rest of the shirt is white.`,
  },
};

const SCENE_TAIL = ' Photorealistic. Show one product only. Do not add any text, logos or watermarks.';

/** A printed mockup's provider job id: the design's asset id, the product and the model call's own id. */
export const PRINT_TRUE_JOB = 'print-true:';

/** The design, product and inner call id of a printed mockup's provider id; undefined for any other id. */
export function parsePrintTrueId(id: string): { design: string; product: string; inner: string } | undefined {
  if (!id.startsWith(PRINT_TRUE_JOB)) return undefined;
  const [design, product, ...inner] = id.slice(PRINT_TRUE_JOB.length).split(':');
  return design && product && inner.length > 0 ? { design, product, inner: inner.join(':') } : undefined;
}

/**
 * The mockup pack's printed products on `provider` (the job's image adapter), reading the design with `readAsset`: one call draws the scene with a green print area (no image
 * sent, so the model never redraws the design), and status prints the design file into it. The job keeps its price: one image at the model's rate.
 */
export function createPrintTrue(provider: ImageProvider, readAsset: (id: string) => Promise<Uint8Array>) {
  const printed = new Map<string, ProviderStatus>(); // a finished print, until the job is released: status may be asked again before delivery ends
  const inner = (job: ImageProviderJob, id: string): ImageProviderJob => ({ ...job, providerJobId: id });
  return {
    /** Reads the design (a failure is a clean release: nothing was sent) and returns the scene prompt the model gets and the one billed call. */
    async prepare(req: ImageSubmitRequest, designId: string, product: string): Promise<{ prompt: string; send: () => Promise<{ providerJobId: string }> }> {
      const p = Object.hasOwn(PRINT_TRUE_PRODUCTS, product) ? PRINT_TRUE_PRODUCTS[product] : undefined;
      if (!p) throw new Error(`${product} is not printed from the design file`);
      const { width, height, orientation } = await sharp(await readAsset(designId)).metadata();
      if (!width || !height) throw new Error('the design is not an image');
      const prompt = p.scene(areaWords((orientation ?? 1) >= 5 ? height / width : width / height)) + SCENE_TAIL; // EXIF 5-8 turn the picture a quarter
      return {
        prompt,
        send: async () => {
          const { providerJobId } = await provider.submit({ ...req, prompt, imageUrls: [] });
          return { providerJobId: `${PRINT_TRUE_JOB}${designId}:${product}:${providerJobId}` };
        },
      };
    },
    /**
     * The call's status; once it succeeded, the scene with the design printed in, inline. A download or a read that fails throws, so the next poll tries again; a scene with no
     * green print area is a failed job billed at the call's cost, which the member can run again.
     */
    async status(job: ImageProviderJob): Promise<ProviderStatus> {
      const kept = printed.get(job.providerJobId);
      if (kept) return kept;
      const ids = parsePrintTrueId(job.providerJobId);
      if (!ids) throw new Error(`not a printed mockup: ${job.providerJobId}`);
      const s = await provider.status(inner(job, ids.inner));
      if (s.state !== 'succeeded') return s;
      const res = await fetch(s.outputUrl);
      if (!res.ok) throw new Error(`the scene could not be downloaded: HTTP ${res.status}`);
      const scene = Buffer.from(await res.arrayBuffer());
      const design = Buffer.from(await readAsset(ids.design));
      let done: ProviderStatus;
      try {
        const png = await printTrue(scene, design, PRINT_TRUE_PRODUCTS[ids.product] ?? { shape: 'quad' });
        done = { ...s, outputUrl: `data:image/png;base64,${png.toString('base64')}` };
      } catch (e) {
        done = { state: 'failed', error: `the design could not be printed on the scene: ${e instanceof Error ? e.message : e}`.slice(0, 1000), costUsd: s.costUsd, costSource: s.costSource };
      }
      printed.set(job.providerJobId, done);
      return done;
    },
    async cancel(job: ImageProviderJob): Promise<{ supported: boolean }> {
      const ids = parsePrintTrueId(job.providerJobId);
      return ids ? provider.cancel(inner(job, ids.inner)) : { supported: false };
    },
    async release(job: ImageProviderJob): Promise<void> {
      printed.delete(job.providerJobId);
      const ids = parsePrintTrueId(job.providerJobId);
      if (ids) await provider.release?.(inner(job, ids.inner));
    },
  };
}
