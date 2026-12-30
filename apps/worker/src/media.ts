// ffprobe and ffmpeg (the static binaries from npm) for checking an output clip, cutting its poster and taking stills of a preset clip.
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FAST_CLIP_FPS, isFastClip, SLOWED_FPS } from '@cvs/core/providers/fal';
import type { ReframeFill, ReframeRatio } from '@cvs/core/queue';
import { frameTimes } from '@cvs/core/suggest';
import ffmpegPath from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import sharp from 'sharp';

const run = promisify(execFile);

/** Size of the first video stream. */
export async function probeSize(file: string): Promise<{ width: number; height: number }> {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file]);
  const stream = (JSON.parse(stdout) as { streams?: { width: number; height: number }[] }).streams?.[0];
  if (!stream) throw new Error('the output has no video stream');
  return stream;
}

/** The image type from the file's first bytes (the provider's content type is not trusted), or undefined when it is not a PNG, JPEG or WebP. */
export function sniffImage(b: Uint8Array): { mime: string; ext: string } | undefined {
  const at = (i: number, text: string) => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b[0] === 0x89 && at(1, 'PNG')) return { mime: 'image/png', ext: 'png' };
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { mime: 'image/webp', ext: 'webp' };
  return undefined;
}

/** The ratio of `ratios` closest to the image as it is seen (EXIF orientation applied); 'auto' when the model offers no fixed ratio. */
export async function closestRatio(bytes: Uint8Array, ratios: string[]): Promise<string> {
  const fixed = ratios.filter((r) => r !== 'auto');
  const { width = 0, height = 0, orientation = 1 } = await sharp(bytes).metadata();
  if (!fixed.length || !width || !height) return 'auto';
  const shape = Math.log(orientation >= 5 ? height / width : width / height);
  const off = (r: string) => {
    const [w, h] = r.split(':').map(Number);
    return Math.abs(Math.log(w! / h!) - shape);
  };
  return fixed.reduce((best, r) => (off(r) < off(best) ? r : best));
}

/** An image output's tile preview: a JPEG of the upright image, its longest side at most 1024 px (never enlarged), transparency on white. */
export async function imagePreview(bytes: Uint8Array): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(bytes).rotate().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Writes the first frame as a JPEG no wider than 480 px. */
export async function extractPoster(video: string, jpeg: string): Promise<void> {
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', video, '-frames:v', '1', '-vf', "scale='min(480,iw)':-2", '-q:v', '3', jpeg]);
}

const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];

/**
 * A Smart Remake shot as the edit is sent it: `keep` seconds of the video from `start`, silent, fitted inside 1280x1280 (the edit makes 720p), then
 * held on its last frame up to `seconds` (the edit takes at least 2 s). The hold is as long as `seconds` and the output is cut to `seconds`, so a
 * shot the source ends early in still comes out whole; one with no frame at all comes out empty, which the caller checks before paying. A source faster than
 * FAST_CLIP_FPS is cut at that rate, which the edit takes.
 */
export async function cutShot(video: string, start: number, keep: number, seconds: number, out: string): Promise<void> {
  const vf = `scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,tpad=stop_mode=clone:stop_duration=${seconds}`;
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-ss', start.toFixed(3), '-t', keep.toFixed(3), '-i', video, '-an', '-vf', vf, '-t', String(seconds), '-fpsmax', String(FAST_CLIP_FPS), ...H264, out]);
}

/** The encode's own limit, under the queue's 600 s expiry (which also covers the download and the upload): a hung ffmpeg must not hold a slot for good. */
export const COMPRESS_TIMEOUT_MS = 480_000;

/**
 * A smaller copy of a clip for chat or a marketplace: H.264 at CRF 28 (veryfast: about 1.7x quicker than medium on a 7 s 1080x1920 sample, with a
 * similar size), the same size unless the long side tops 1920 px, AAC 96k when there is sound, the index up front for a quick start.
 */
export async function compressClip(video: string, out: string, { signal, timeoutMs = COMPRESS_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  const fit = "scale=w='if(gt(iw,ih),min(1920,iw),-2)':h='if(gt(iw,ih),-2,min(1920,ih))':force_divisible_by=2";
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', video, '-map', '0:v:0', '-map', '0:a:0?', '-vf', fit, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out], { timeout: timeoutMs, signal });
}

/** `n` rounded down to an even number (H.264 in 4:2:0 needs even sides), at least 2. */
const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/**
 * The ffmpeg arguments that put a `width` x `height` clip into a `ratio` frame. Every shape offered is portrait or square, so the frame's height is the
 * clip's long side (at most 1920 px) and its width follows the ratio. The clip is fitted inside, which never crops it and, with that height, never enlarges
 * it, and centred over a blurred, darkened copy of itself scaled to cover the frame ('blur') or over black. Its sound, when it has any, is brought to -14 LUFS
 * (the level social apps play at; loudnorm in one pass) and fades out over the last 0.3 s; `lufs`, the sound's measured loudness, keeps hiss below QUIET_LUFS
 * as it is. H.264 yuv420p and AAC with the index up front.
 */
export function reframeArgs(video: string, out: string, clip: { width: number; height: number; seconds: number; audio: boolean; lufs?: number }, ratio: ReframeRatio, fill: ReframeFill): string[] {
  const [rw, rh] = ratio.split(':').map(Number) as [number, number];
  const h = even(Math.min(1920, Math.max(clip.width, clip.height)));
  const w = even((h * rw) / rh);
  // ffmpeg fits the frames as it decodes them, so a clip stored on its side with a rotation tag is fitted upright.
  const fit = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const graph =
    fill === 'black'
      ? `[0:v:0]${fit},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black[v]`
      : `[0:v:0]split[a][b];[a]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},gblur=sigma=${Math.round(w / 20)},eq=brightness=-0.15,setsar=1[bg];[b]${fit}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[v]`;
  const fade = clip.seconds > 0.3 ? `afade=t=out:st=${(clip.seconds - 0.3).toFixed(3)}:d=0.3` : '';
  const af = [clip.lufs !== undefined && clip.lufs < QUIET_LUFS ? '' : 'loudnorm=I=-14:TP=-1.5:LRA=11', fade].filter(Boolean).join(',');
  // loudnorm works at 192 kHz, so the sound is set back to 48 kHz.
  const sound = clip.audio ? ['-map', '0:a:0', ...(af ? ['-af', af] : []), '-c:a', 'aac', '-b:a', '128k', '-ar', '48000'] : [];
  return ['-y', '-v', 'error', '-i', video, '-filter_complex', graph, '-map', '[v]', ...sound, ...H264, out];
}

/** Below this a clip's sound is only background hiss: one-pass loudnorm would lift it about 50 dB into a roar (measured: -66 dB noise came out at -17 dB). */
export const QUIET_LUFS = -45;

/** Reframes `video` into `out` (reframeArgs), bounded like a compression: a hung ffmpeg must not hold a slot for good. */
export async function reframeClip(video: string, out: string, ratio: ReframeRatio, fill: ReframeFill, { signal, timeoutMs = COMPRESS_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', video], { timeout: timeoutMs, signal });
  const { streams = [], format } = JSON.parse(stdout) as { streams?: { codec_type: string; width?: number; height?: number }[]; format?: { duration?: string } };
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v?.width || !v.height) throw new Error('the clip has no video stream');
  const clip = { width: v.width, height: v.height, seconds: Number(format?.duration) || 0, audio: streams.some((s) => s.codec_type === 'audio'), lufs: undefined as number | undefined };
  if (clip.audio) {
    // ebur128's summary (framelog=verbose keeps its 10 readings a second out of stderr); digital silence reads -70.
    const { stderr } = await run(requireFfmpeg(), ['-hide_banner', '-nostats', '-i', video, '-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-'], { timeout: timeoutMs, signal });
    clip.lufs = Number([...stderr.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1)?.[1] ?? Number.NaN);
  }
  await run(requireFfmpeg(), reframeArgs(video, out, clip, ratio, fill), { timeout: timeoutMs, signal });
}

/**
 * The ffmpeg arguments that stitch the frames `00.png` to `07.png` of `dir` (the photo, then the 7 horizontal views) into a turntable: 3 laps at 3 frames a second
 * (8 s) with the picture cross-fading from one angle to the next at 24 fps (192 frames), H.264 yuv420p with the index up front; the frames are all one size already.
 */
export const turntableArgs = (dir: string, out: string): string[] => [
  '-y', '-v', 'error', '-stream_loop', '2', '-framerate', '3', '-i', join(dir, '%02d.png'),
  '-vf', 'framerate=fps=24:interp_start=0:interp_end=255:scene=100,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', out,
];

/** Stitches the frames of `dir` into `out` (turntableArgs), bounded like a compression: a hung ffmpeg must not hold a slot for good. */
export async function turntableClip(dir: string, out: string, { signal, timeoutMs = COMPRESS_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  await run(requireFfmpeg(), turntableArgs(dir, out), { timeout: timeoutMs, signal });
}

/** Bounds each ffprobe and ffmpeg call of ensureH264. Delivery runs in the reconcile loop (no queue expiry covers it), so a hung process would stall every job polled after it. */
export const H264_TIMEOUT_MS = 480_000;

/**
 * `video` as it will be stored: when its video is not 8-bit 4:2:0 H.264 (fal's Seedance 2.5 can return HEVC, and 10-bit or 4:2:2 H.264 does not play in
 * browsers either) a copy at `out` encoded with the H264 settings in the same size and rate, the sound copied when it is AAC and encoded as AAC otherwise;
 * a playable clip comes back untouched. A clip that cannot be probed or converted (error or timeout) is returned as it came and `onFail` told: a paid
 * output is better kept as it is than lost. When `signal` aborts (the worker is stopping) it throws instead, so the clip is delivered again by the next worker.
 */
export async function ensureH264(video: string, out: string, { signal, timeoutMs = H264_TIMEOUT_MS, onFail }: { signal?: AbortSignal; timeoutMs?: number; onFail?: (e: unknown) => void } = {}): Promise<string> {
  try {
    const { stdout } = await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', video], { timeout: timeoutMs, signal });
    const streams = (JSON.parse(stdout) as { streams?: { codec_type: string; codec_name: string; pix_fmt?: string }[] }).streams ?? [];
    const v = streams.find((s) => s.codec_type === 'video');
    if (!v || (v.codec_name === 'h264' && (v.pix_fmt === 'yuv420p' || v.pix_fmt === 'yuvj420p'))) return video;
    const audio = streams.find((s) => s.codec_type === 'audio')?.codec_name === 'aac' ? 'copy' : 'aac';
    await stillSlot(() => run(requireFfmpeg(), ['-y', '-v', 'error', '-i', video, '-map', '0:v:0', '-map', '0:a:0?', ...H264, '-c:a', audio, out], { timeout: timeoutMs, signal }));
    return out;
  } catch (e) {
    if (signal?.aborted) throw e;
    onFail?.(e);
    return video;
  }
}

/**
 * An input clip as a provider gets it: one faster than FAST_CLIP_FPS (a phone's slow motion, a 97 fps export, which every model refuses) re-encoded as an MP4
 * at SLOWED_FPS with the H264 settings, the same length and size (an odd side loses its last pixel row, as 4:2:0 needs even sides), the sound copied when it
 * is AAC and encoded as AAC otherwise; any other clip comes back untouched, and so does one ffprobe cannot read (the provider decides, as before). The file
 * is the member's upload, so both tools read it only as MP4/MOV from the local file (the upload takes no other video), never by a guessed format or another
 * protocol. HDR video (PQ or HLG, an iPhone's default) is tone-mapped to SDR BT.709, which the 8-bit encode keeps; untouched, it would come out washed out.
 * Shares the worker's ffmpeg slots; a fast clip that cannot be converted, or whose copy tops `maxBytes` (200 MB, the most any model takes), throws, so the job
 * fails before it is paid for. Not given the worker's stop signal: systemd stops ffmpeg with the worker, and nothing has been sent yet.
 */
export async function slowFastClip(bytes: Uint8Array, contentType: string, { timeoutMs = H264_TIMEOUT_MS, maxBytes = 200 * 1024 * 1024 } = {}): Promise<{ bytes: Uint8Array; contentType: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'cvs-fps-'));
  try {
    const src = join(dir, 'in');
    await writeFile(src, bytes);
    const input = ['-protocol_whitelist', 'file', '-f', 'mov', '-i', src];
    const probed = await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,avg_frame_rate,color_transfer', '-of', 'json', ...input], { timeout: timeoutMs }).catch((e: unknown) => {
      // execFile's message starts with the command line; ffprobe's own reason is in stderr.
      const why = (e as { stderr?: string }).stderr?.trim().split('\n')[0] || (e instanceof Error ? e.message : String(e));
      console.warn(`worker: could not read an input clip's frame rate, so it is sent as it is: ${why}`);
      return null;
    });
    if (!probed) return { bytes, contentType };
    const { stdout } = probed;
    const streams = (JSON.parse(stdout) as { streams?: { codec_type: string; codec_name: string; avg_frame_rate?: string; color_transfer?: string }[] }).streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const [num = 0, den = 0] = (video?.avg_frame_rate ?? '').split('/').map(Number);
    if (!(den > 0 && isFastClip(num / den))) return { bytes, contentType };
    const out = join(dir, 'out.mp4');
    const audio = streams.find((s) => s.codec_type === 'audio')?.codec_name === 'aac' ? 'copy' : 'aac';
    const hdr = video?.color_transfer === 'smpte2084' || video?.color_transfer === 'arib-std-b67';
    // setparams: zscale finds no path from a clip that tags its transfer but not its primaries or matrix, and PQ or HLG video is BT.2020 in practice.
    const toSdr = hdr ? ',setparams=color_primaries=bt2020:colorspace=bt2020nc,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv' : '';
    await stillSlot(() => run(requireFfmpeg(), ['-y', '-v', 'error', ...input, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `fps=${SLOWED_FPS},crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0${toSdr}`, ...H264, '-c:a', audio, out], { timeout: timeoutMs }));
    const { size } = await stat(out);
    if (size > maxBytes) throw new Error(`the clip is ${Math.round(size / 1048576)} MB once slowed to ${SLOWED_FPS} fps, over the ${Math.round(maxBytes / 1048576)} MB a model takes`);
    return { bytes: await readFile(out), contentType: 'video/mp4' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The first `seconds` of a clip, silent: a remake shot's edit cut back to the shot's own length. */
export async function trimClip(clip: string, seconds: number, out: string): Promise<void> {
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', clip, '-t', seconds.toFixed(3), '-an', ...H264, out]);
}

/** Two clips side by side at the right one's height, silent, as long as the shorter: a remake's before and after. */
export async function sideBySide(left: string, right: string, out: string): Promise<void> {
  const { height } = await probeSize(right);
  const fit = (i: number) => `[${i}:v:0]scale=-2:${height},setsar=1,fps=24[v${i}]`;
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', left, '-i', right, '-filter_complex', `${fit(0)};${fit(1)};[v0][v1]hstack=inputs=2:shortest=1[out]`, '-map', '[out]', ...H264, out]);
}

/** The sound's fade out and in at a hard cut of concatClips, in seconds. */
const CUT_FADE_S = 0.025;

/** Whether a file has an audio stream. */
async function hasAudio(file: string, o: { signal?: AbortSignal; timeout?: number }): Promise<boolean> {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], o);
  return stdout.trim() !== '';
}

/**
 * Clips joined end to end into one H.264 MP4 at the first clip's size (with `largest`, the largest clip's of the first one's orientation, so a storyboard scene made again on
 * a smaller model does not shrink the others), each fitted inside it, so clips of another size or rate still join. Silent unless
 * `audio` is set and a clip has sound: then each clip's sound (or silence for a silent clip) is cut or padded to its own video length, so the sound stays
 * in step clip after clip. With `fade` (seconds) each join is a crossfade of that length, picture and sound, so the result is `fade` shorter per join; one
 * clip is never faded. `cuts[k]` makes the join after clip k a hard cut all the same (a storyboard clip that ends on the next scene's first frame), its sound
 * faded out and in over CUT_FADE_S. Smart
 * Remake passes no options and keeps its silent, untimed hard cut; `timeoutMs` and `signal` kill ffmpeg.
 */
export async function concatClips(
  clips: string[],
  out: string,
  { audio = false, fade = 0, cuts = [], largest = false, signal, timeoutMs }: { audio?: boolean; fade?: number; cuts?: readonly boolean[]; largest?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const o = { signal, timeout: timeoutMs };
  const [first, ...rest] = await Promise.all((largest ? clips : clips.slice(0, 1)).map(probeSize));
  const { width, height } = rest.reduce((a, c) => (c.width > c.height === a.width > a.height && c.width * c.height > a.width * a.height ? c : a), first!);
  const fit = clips.map((_, i) => `[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24[v${i}]`);
  const sound = audio ? await Promise.all(clips.map((c) => hasAudio(c, o))) : [];
  // Clips joined by a cut play as one part; the parts crossfade into each other.
  const parts: number[][] = [];
  clips.forEach((_, i) => (i > 0 && cuts[i - 1] ? parts.at(-1)!.push(i) : parts.push([i])));
  const fading = fade > 0 && parts.length > 1;
  const seconds = fading || sound.some(Boolean) ? await Promise.all(clips.map((c) => probeVideoSeconds(c))) : [];
  const partSeconds = parts.map((p) => p.reduce((sum, i) => sum + seconds[i]!, 0));
  // A crossfade is at most half the shortest part. Each step joins the next part onto the picture so far, which ends at `end`.
  const f = fading ? Math.min(fade, ...partSeconds.map((s) => s / 2)) : 0;
  const chain = (kind: 'v' | 'a', to: string) => {
    const labels = parts.map((p, j) => (p.length === 1 ? `${kind}${p[0]}` : `${kind}p${j}`));
    // concat's picture leaves on a microsecond timebase; xfade needs both inputs on the clips' 1/24.
    const merge = parts.flatMap((p, j) => (p.length === 1 ? [] : [`${p.map((i) => `[${kind}${i}]`).join('')}concat=n=${p.length}:${kind === 'v' ? 'v=1:a=0,settb=1/24' : 'v=0:a=1'}[${labels[j]}]`]));
    let from = labels[0]!;
    let end = partSeconds[0]!;
    return [
      ...merge,
      ...labels.slice(1).map((next, k) => {
        const label = k === labels.length - 2 ? to : `${kind}x${k}`;
        const step = `[${from}][${next}]${kind === 'v' ? `xfade=transition=fade:duration=${f.toFixed(3)}:offset=${(end - f).toFixed(3)}` : `acrossfade=d=${f.toFixed(3)}`}[${label}]`;
        from = label;
        end += partSeconds[k + 1]! - f;
        return step;
      }),
    ];
  };
  if (!sound.some(Boolean)) {
    const join = fading ? chain('v', 'out') : [`${clips.map((_, i) => `[v${i}]`).join('')}concat=n=${clips.length}:v=1:a=0[out]`];
    await run(requireFfmpeg(), ['-y', '-v', 'error', ...clips.flatMap((c) => ['-i', c]), '-filter_complex', [...fit, ...join].join(';'), '-map', '[out]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], o);
    return;
  }
  // At a hard cut the sound fades out and in over a few milliseconds, so the jump between two clips' sound does not click; the length stays the same.
  const edge = (i: number) =>
    (i > 0 && cuts[i - 1] ? `,afade=t=in:d=${CUT_FADE_S}` : '') + (i < clips.length - 1 && cuts[i] ? `,afade=t=out:st=${(seconds[i]! - CUT_FADE_S).toFixed(3)}:d=${CUT_FADE_S}` : '');
  const tracks = clips.map((_, i) =>
    sound[i]
      ? `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${seconds[i]!.toFixed(3)},asetpts=PTS-STARTPTS${edge(i)}[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=0:${seconds[i]!.toFixed(3)}[a${i}]`,
  );
  const join = fading ? [...chain('v', 'out'), ...chain('a', 'aout')] : [`${clips.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${clips.length}:v=1:a=1[out][aout]`];
  await run(requireFfmpeg(), ['-y', '-v', 'error', ...clips.flatMap((c) => ['-i', c]), '-filter_complex', [...fit, ...tracks, ...join].join(';'), '-map', '[out]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out], o);
}

/**
 * The source video with each remade part laid over its own span and the rest as it was, at the source's length and sound: a remake's full-length
 * cut. It takes the first part's size, as the parts were made from the source as it is shown (a phone clip's rotation applied, which its stream
 * size leaves out). Every span is cut on one 24 fps frame grid of the source's timeline (a part is cut or held on its last frame to exactly its
 * frames), so rounding each span on its own cannot add up and slide later parts off the source's sound; parts come in time order.
 */
export async function spliceClips(video: string, parts: { start: number; seconds: number; clip: string }[], out: string): Promise<void> {
  const [{ width, height }, total] = await Promise.all([probeSize(parts[0]!.clip), probeVideoSeconds(video)]);
  const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const frame = (t: number) => Math.round(t * 24); // the frame of the output's 24 fps grid at `t` seconds
  const last = frame(total);
  const gaps: [number, number][] = [];
  let at = 0;
  for (const p of parts) {
    if (frame(p.start) > at) gaps.push([at, frame(p.start)]);
    at = frame(p.start + p.seconds);
  }
  if (last > at) gaps.push([at, last]);
  const graph = [`[0:v:0]split=${Math.max(1, gaps.length)}${gaps.map((_, g) => `[s${g}]`).join('') || '[s0]'}`];
  const seq: string[] = [];
  let g = 0;
  const gap = (from: number, to: number) => {
    graph.push(`[s${g}]fps=24,trim=start_frame=${from}:end_frame=${to},setpts=PTS-STARTPTS,${fit}[g${g}]`);
    seq.push(`[g${g++}]`);
  };
  at = 0;
  parts.forEach((p, i) => {
    if (frame(p.start) > at) gap(at, frame(p.start));
    const end = frame(p.start + p.seconds);
    graph.push(`[${i + 1}:v:0]setpts=PTS-STARTPTS,fps=24,tpad=stop_mode=clone:stop_duration=${(p.seconds + 1).toFixed(3)},trim=end_frame=${end - frame(p.start)},${fit}[c${i}]`);
    seq.push(`[c${i}]`);
    at = end;
  });
  if (last > at) gap(at, last);
  if (gaps.length === 0) graph.push('[s0]nullsink');
  graph.push(`${seq.join('')}concat=n=${seq.length}:v=1:a=0[out]`);
  const sound = ['-map', '0:a:0?', '-c:a', 'aac'];
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', video, ...parts.flatMap((p) => ['-i', p.clip]), '-filter_complex', graph.join(';'), '-map', '[out]', ...sound, '-t', total.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
}

/** A clip's length in seconds, as ffprobe reads it. */
export async function probeSeconds(file: string): Promise<number> {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(stdout.trim());
}

/**
 * How long a video's first video stream plays, from its packets' timestamps (edit lists applied), in seconds; 0 without video packets. The MP4 header
 * (`mvhd`), which `probeSeconds` and the upload read, is written by whoever made the file and can claim any length.
 */
export async function probeVideoSeconds(file: string): Promise<number> {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', file], { maxBuffer: 64 * 1024 * 1024 });
  let first = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const line of stdout.split('\n')) {
    const [pts, duration] = line.split(',').map(Number);
    if (!Number.isFinite(pts)) continue;
    first = Math.min(first, pts!);
    end = Math.max(end, pts! + (duration || 0));
  }
  return end > 0 ? end - Math.max(0, first) : 0;
}

/** Free still-cutting ffmpeg slots, and the cuts waiting for one. */
let freeStills = 4;
const stillQueue: (() => void)[] = [];

/** Runs `cut` when one of four ffmpeg slots is free, shared by every extractFrames in this worker: a scene pick asks for up to 30 stills, and four picks run at once. */
export async function stillSlot<T>(cut: () => Promise<T>): Promise<T> {
  if (freeStills > 0) freeStills--;
  else await new Promise<void>((go) => stillQueue.push(go));
  try {
    return await cut();
  } finally {
    const next = stillQueue.shift();
    if (next) next(); // the slot passes straight to the next cut
    else freeStills++;
  }
}

/**
 * `n` evenly spaced stills of an MP4 (or one at each of the given times in seconds, kept inside the clip) as small JPEGs (512 px on the long side at most), in
 * time order, and the clip's length in seconds. `video` is the clip's bytes, or a function that saves it to the given file (a large one then stays on disk).
 */
export async function extractFrames(video: Uint8Array | ((file: string) => Promise<void>), n: number | number[]): Promise<{ seconds: number; stills: Uint8Array[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'cvs-frames-'));
  try {
    const file = join(dir, 'clip.mp4');
    await (typeof video === 'function' ? video(file) : writeFile(file, video));
    const seconds = await probeSeconds(file);
    if (!(seconds > 0)) throw new Error('the clip has no duration');
    const times = typeof n === 'number' ? frameTimes(seconds, n) : n.map((t) => Math.min(Math.max(t, 0), Math.max(seconds - 0.1, 0)));
    const scale = 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2';
    let failed = false; // the cuts still waiting for a slot are skipped, so none starts in a folder being removed
    const stills = await Promise.all(
      times.map((t, k) =>
        stillSlot(async () => {
          if (failed) throw new Error('an earlier still failed');
          const jpeg = join(dir, `${k}.jpg`);
          // A hung ffmpeg would hold one of the four shared slots for good; one still takes well under a second.
          await run(requireFfmpeg(), ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', scale, '-q:v', '4', jpeg], { timeout: 30_000 }).catch((e) => {
            failed = true;
            throw e;
          });
          return new Uint8Array(await readFile(jpeg));
        }),
      ),
    );
    return { seconds, stills };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Be Vietnam Pro Bold (SIL Open Font License 1.1, assets/fonts/OFL.txt): a bold face with every Vietnamese glyph, shipped with the worker's checkout. */
const END_FONT = fileURLToPath(new URL('../assets/fonts/BeVietnamPro-Bold.ttf', import.meta.url));
/** How long the end text stays on screen, at the end of the clip. */
export const END_TEXT_SECONDS = 2;
export type EndTextPosition = 'bottom' | 'middle' | 'top';

/** `text` in lines of at most `max` characters, broken at spaces; a word longer than a line is cut. */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else for (let i = 0; i < word.length; i += max) lines.push(word.slice(i, i + max));
  }
  return lines;
}

/**
 * The font size and lines of the end text on a `width` x `height` frame: about 7% of the short side, shrunk until the text fits in 3 lines across 88% of
 * the width (a bold glyph is taken as 0.6 of the size wide), but never under 4%.
 */
export function endTextLayout(text: string, width: number, height: number): { size: number; lines: string[] } {
  const short = Math.min(width, height);
  for (let size = Math.round(short * 0.07); ; size = Math.round(size * 0.9)) {
    const lines = wrapText(text, Math.max(1, Math.floor((width * 0.88) / (size * 0.6))));
    if (lines.length <= 3 || size * 0.9 < short * 0.04) return { size, lines };
  }
}

/**
 * Burns `text` (the member's own words) over the last END_TEXT_SECONDS of `video` into `out`: white bold lines centred on a translucent dark band at the
 * bottom, middle or top, clear of the margins a phone app draws over. The text and the font go to ffmpeg as files in a scratch folder it runs in, so
 * nothing the member typed is parsed by the filter graph and no path needs escaping; `expansion=none` keeps drawtext from reading %{...} in it. The video
 * is re-encoded (H.264, yuv420p) and the sound copied as it is.
 */
export async function burnEndText(video: string, out: string, text: string, position: EndTextPosition): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'cvs-endtext-'));
  try {
    const [{ width, height }, { stdout }] = await Promise.all([probeSize(video), run(ffprobe.path, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video])]);
    const seconds = Number(stdout.trim());
    if (!(seconds > 0)) throw new Error('the clip has no duration');
    const { size, lines } = endTextLayout(text.normalize('NFC'), width, height);
    if (lines.length === 0) throw new Error('the end text is empty');
    const lineHeight = Math.round(size * 1.35);
    const pad = Math.round(size * 0.5);
    const band = lines.length * lineHeight + 2 * pad;
    const top = position === 'top' ? Math.round(height * 0.08) : position === 'middle' ? Math.round((height - band) / 2) : height - Math.round(height * 0.12) - band;
    const on = `enable='gte(t,${Math.max(0, seconds - END_TEXT_SECONDS).toFixed(3)})'`;
    await copyFile(END_FONT, join(dir, 'font.ttf'));
    await Promise.all(lines.map((line, i) => writeFile(join(dir, `line${i}.txt`), line, 'utf8')));
    // drawtext puts a line's highest glyph at y, so y = baseline - ascent sets every line on its own baseline whatever its accents.
    const filters = [
      `drawbox=x=0:y=${top}:w=iw:h=${band}:color=black@0.55:t=fill:${on}`,
      ...lines.map((_, i) => `drawtext=fontfile=font.ttf:textfile=line${i}.txt:expansion=none:fontcolor=white:fontsize=${size}:x=(w-text_w)/2:y=${top + pad + i * lineHeight + Math.round(size * 1.02)}-ascent:${on}`),
    ];
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', video, '-vf', filters.join(','), '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out], { cwd: dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function requireFfmpeg(): string {
  if (!ffmpegPath) throw new Error('ffmpeg-static has no binary for this platform');
  return ffmpegPath;
}
