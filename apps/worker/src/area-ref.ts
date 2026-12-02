// Paint-to-fix with a reference (feature `area_fix` with a third image, owner pick 2026-12-02): the member paints the wrong area of a photo and adds the right design or product.
// Bria GenFill takes no reference, and an edit model given the whole photo moves the framing or the shirt colour (a fal spike on 2026-12-02: Seedream 4.5 and Nano Banana Pro
// shifted the picture, Qwen recoloured the fabric). So the worker sends Seedream 4.5 Edit a crop around the painted area with the reference, and pastes the crop it returns
// back through the mask, feathered: outside the painted area the photo stays as it was, pixel for pixel. In the spike this put a text design and a logo badge in exactly (2/2).
// The fal call is queued like any other (the job's provider id carries the photo and mask, from which status pastes the result once fal answers), so nothing waits at submit.
import type { ImageProvider, ImageProviderJob, ImageSubmitRequest, ProviderStatus } from '@cvs/core/providers';
import sharp from 'sharp';
import { fitForInline } from './real-providers';

/** An area fix with a reference: its provider id is this, the photo and mask asset ids, then fal's own id (which may hold colons, so it comes last). */
export const AREA_REF_JOB = 'arearef:';
/** fal's Seedream 4.5 Edit, a flat $0.04 a picture like GenFill (the row's price): the spike's only model to keep both the design and the crop's framing. */
export const AREA_REF_ENDPOINT = 'fal-ai/bytedance/seedream/v4.5/edit';

/** The fixed instruction; the member's words (what belongs in the painted area) follow it. */
export const AREA_REF_PROMPT =
  'Image 1 is a close crop of a product photo with a plain blank patch where a wrong part was removed. Draw the design or product in Image 2 on that patch, reproduced exactly ' +
  '(the same words, letters, colours, shapes and layout), centred on the patch and about as large as it, following the surface, its folds and its lighting. Keep everything ' +
  'else in Image 1 exactly as it is: the framing, the colours of the product and the background';

export type Box = { left: number; top: number; width: number; height: number };

/** How much the mask's edge is blurred for the paste, about a third of a percent of the photo's longer side. */
const featherSigma = (w: number, h: number) => Math.max(1, Math.max(w, h) / 300);

/**
 * The part of a w x h photo sent to the model: the mask's painted pixels (from 128 up, the threshold GenFill's mask is read at) with a margin of a quarter of their longer side for
 * context, at least 32 px and past the blurred edge of the paste, within the photo. Null when nothing is painted. `mask` is one grey channel, w x h.
 */
export function cropBox(mask: Uint8Array, w: number, h: number): Box | null {
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]! < 128) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const m = Math.max(32, Math.ceil(3 * featherSigma(w, h)) + 1, Math.round(0.25 * Math.max(x1 - x0 + 1, y1 - y0 + 1)));
  const left = Math.max(0, x0 - m);
  const top = Math.max(0, y0 - m);
  return { left, top, width: Math.min(w, x1 + 1 + m) - left, height: Math.min(h, y1 + 1 + m) - top };
}

/**
 * The photo upright (the member painted it as the browser shows it, turned by its rotation tag) as RGBA, its own alpha kept (a Background Remover cut-out stays transparent
 * outside the fix), and the mask as one grey channel at the photo's size.
 */
async function readBoth(photo: Uint8Array, mask: Uint8Array) {
  const { data: rgba, info } = await sharp(photo).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // A transparent pixel is unpainted; flattening drops the alpha, so the grey is one channel.
  const grey = await sharp(mask).flatten({ background: '#000000' }).resize(info.width, info.height, { fit: 'fill', kernel: 'nearest' }).greyscale().raw().toBuffer();
  return { rgba, grey, width: info.width, height: info.height };
}

/**
 * Blanks the painted pixels of `rgb` (the crop, box-sized, three channels) in place: they take the mean colour of the unpainted ones, then a wide blur of that, so the patch
 * follows the light around it. Seedream given the wrong print kept part of it in one prod run of three (2026-12-02: the old print's last line under the new logo); a model
 * that cannot see the wrong part cannot keep it. `grey` is the photo's mask, `width` its width.
 */
export async function blankPainted(rgb: Buffer, grey: Uint8Array, box: Box, width: number): Promise<void> {
  const painted = (x: number, y: number) => grey[(box.top + y) * width + box.left + x]! >= 128;
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      if (painted(x, y)) continue;
      for (let k = 0; k < 3; k++) sum[k]! += rgb[(y * box.width + x) * 3 + k]!;
      n++;
    }
  }
  if (n === 0) return; // painted edge to edge: nothing around to borrow
  const mean = sum.map((s) => Math.round(s / n));
  const filled = Buffer.from(rgb);
  for (let y = 0; y < box.height; y++) for (let x = 0; x < box.width; x++) if (painted(x, y)) filled.set(mean, (y * box.width + x) * 3);
  const sigma = Math.min(1000, Math.max(2, Math.max(box.width, box.height) / 8)); // sharp refuses a sigma over 1000
  const smooth = await sharp(filled, { raw: { width: box.width, height: box.height, channels: 3 } }).blur(sigma).raw().toBuffer();
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const c = (y * box.width + x) * 3;
      if (painted(x, y)) rgb.set(smooth.subarray(c, c + 3), c);
    }
  }
}

/** The crop of the photo the model gets, its painted area blanked (blankPainted), as an inline image. Throws when nothing is painted (the page refuses such a mask). */
export async function cropForModel(photo: Uint8Array, mask: Uint8Array): Promise<string> {
  const { rgba, grey, width, height } = await readBoth(photo, mask);
  const box = cropBox(grey, width, height);
  if (!box) throw new Error('the mask has no painted area');
  // Only the model's crop is flattened, on white: the model takes no transparency.
  const rgb = await sharp(rgba, { raw: { width, height, channels: 4 } }).extract(box).flatten({ background: '#ffffff' }).raw().toBuffer();
  await blankPainted(rgb, grey, box, width);
  const png = await sharp(rgb, { raw: { width: box.width, height: box.height, channels: 3 } }).png().toBuffer();
  const { bytes, contentType } = await fitForInline(png, 'image/png');
  return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;
}

/**
 * Shifts the model's crop (RGB, box-sized) in place by the mean difference, per channel, between the photo and the crop on the crop's margin: the opaque pixels outside the
 * painted area and its soft edge, which the paste keeps from the photo. Seedream redraws the whole crop a few levels lighter or darker (the first prod run, 2026-12-02: the
 * fabric inside the fix about 10 levels lighter), which showed the painted area as a pale patch; the shift carries the photo's own tone into it. No margin, no shift.
 */
export function matchTone(crop: Buffer, rgba: Uint8Array, alpha: Uint8Array, box: Box, width: number): void {
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const i = (box.top + y) * width + box.left + x;
      if (alpha[i] !== 0 || rgba[i * 4 + 3] !== 255) continue;
      const c = (y * box.width + x) * 3;
      for (let k = 0; k < 3; k++) sum[k]! += rgba[i * 4 + k]! - crop[c + k]!;
      n++;
    }
  }
  if (n === 0) return;
  // At most 32 levels: a lighting drift, never a change the model was asked for (a crop redrawn in another colour keeps it).
  const shift = sum.map((s) => Math.max(-32, Math.min(32, Math.round(s / n))));
  for (let c = 0; c < crop.length; c += 3) for (let k = 0; k < 3; k++) crop[c + k] = Math.min(255, Math.max(0, crop[c + k]! + shift[k]!));
}

/**
 * The photo with the model's crop `out` pasted back where it was cut: scaled to the crop (the model answers at its own size, in the crop's shape), its tone matched to the photo (matchTone), then blended through the mask
 * blurred by featherSigma, so the seam is soft. Outside the painted area and its soft edge (which the crop's margin covers) the photo's pixels are kept. A PNG.
 */
export async function pasteBack(photo: Uint8Array, mask: Uint8Array, out: Uint8Array): Promise<Buffer> {
  const { rgba, grey, width, height } = await readBoth(photo, mask);
  const box = cropBox(grey, width, height);
  if (!box) throw new Error('the mask has no painted area');
  const crop = await sharp(out).resize(box.width, box.height, { fit: 'fill' }).flatten({ background: '#ffffff' }).toColourspace('srgb').raw().toBuffer();
  // sharp's blur answers a raw grey picture in three channels; one is enough.
  const alpha = await sharp(grey, { raw: { width, height, channels: 1 } }).blur(featherSigma(width, height)).extractChannel(0).raw().toBuffer();
  matchTone(crop, rgba, alpha, box, width);
  const px = Buffer.from(rgba);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const a = alpha[(box.top + y) * width + box.left + x]! / 255;
      if (a === 0) continue;
      const p = ((box.top + y) * width + box.left + x) * 4;
      const c = (y * box.width + x) * 3;
      // The opaque crop over the photo at weight a (straight alpha): the photo's colour counts by its own alpha too, so a transparent pixel adds no dark fringe.
      const below = (px[p + 3]! / 255) * (1 - a);
      const out = a + below;
      for (let k = 0; k < 3; k++) px[p + k] = Math.round((crop[c + k]! * a + px[p + k]! * below) / out);
      px[p + 3] = Math.round(out * 255);
    }
  }
  return sharp(px, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** The photo and mask asset ids and fal's id in an area fix's provider id; undefined for any other id. */
export function parseAreaRefId(id: string): { photo: string; mask: string; fal: string } | undefined {
  if (!id.startsWith(AREA_REF_JOB)) return undefined;
  const [photo, mask, ...fal] = id.slice(AREA_REF_JOB.length).split(':');
  return photo && mask && fal.length > 0 ? { photo, mask, fal: fal.join(':') } : undefined;
}

/** The area fix with a reference on `fal` (the fal image adapter), reading the job's photo and mask with `readAsset`. */
export function createAreaRef(fal: ImageProvider, readAsset: (id: string) => Promise<Uint8Array>) {
  const pasted = new Map<string, ProviderStatus>(); // a finished paste, until the job is released: status may be asked again before delivery ends
  const falJob = (job: ImageProviderJob, id: string): ImageProviderJob => ({ ...job, providerJobId: id, model: { ...job.model, endpoint: AREA_REF_ENDPOINT } });
  return {
    /**
     * `assetIds` are the job's inputs: the photo, its mask, the reference. Reading them and cropping happen here, before the call, so the worker releases the estimate when they
     * fail (nothing was sent); the returned function makes the one billed call. The model's resolution stays the job's (its price key).
     */
    async prepare(req: ImageSubmitRequest, assetIds: string[]): Promise<() => Promise<{ providerJobId: string }>> {
      const [photo, mask, reference] = assetIds;
      if (!photo || !mask || !reference) throw new Error('an area fix with a reference takes the photo, its mask and the reference');
      const crop = await cropForModel(await readAsset(photo), await readAsset(mask));
      const prompt = `${AREA_REF_PROMPT}. ${req.prompt}`;
      return async () => {
        const { providerJobId } = await fal.submit({ ...req, model: { ...req.model, endpoint: AREA_REF_ENDPOINT }, prompt, imageUrls: [crop, `asset://${reference}`], ratio: 'auto' });
        return { providerJobId: `${AREA_REF_JOB}${photo}:${mask}:${providerJobId}` };
      };
    },
    /**
     * fal's status of the call; once it succeeded, the photo with the crop pasted back, inline. A download or a read that fails throws, so the next poll tries again (until the
     * run times out); a crop that cannot be pasted (not an image) is a failed job billed at the call's cost.
     */
    async status(job: ImageProviderJob): Promise<ProviderStatus> {
      const kept = pasted.get(job.providerJobId);
      if (kept) return kept;
      const ids = parseAreaRefId(job.providerJobId);
      if (!ids) throw new Error(`not an area fix with a reference: ${job.providerJobId}`);
      const s = await fal.status(falJob(job, ids.fal));
      if (s.state !== 'succeeded') return s;
      const res = await fetch(s.outputUrl);
      if (!res.ok) throw new Error(`the model's crop could not be downloaded: HTTP ${res.status}`);
      const out = new Uint8Array(await res.arrayBuffer());
      const [photo, mask] = await Promise.all([readAsset(ids.photo), readAsset(ids.mask)]);
      let done: ProviderStatus;
      try {
        const png = await pasteBack(photo, mask, out);
        done = { ...s, outputUrl: `data:image/png;base64,${png.toString('base64')}` };
      } catch (e) {
        done = { state: 'failed', error: `the redrawn area could not be pasted back: ${e instanceof Error ? e.message : e}`.slice(0, 1000), costUsd: s.costUsd, costSource: s.costSource };
      }
      pasted.set(job.providerJobId, done);
      return done;
    },
    async cancel(job: ImageProviderJob): Promise<{ supported: boolean }> {
      const ids = parseAreaRefId(job.providerJobId);
      return ids ? fal.cancel(falJob(job, ids.fal)) : { supported: false };
    },
    async release(job: ImageProviderJob): Promise<void> {
      pasted.delete(job.providerJobId);
      const ids = parseAreaRefId(job.providerJobId);
      if (ids) await fal.release?.(falJob(job, ids.fal));
    },
  };
}
