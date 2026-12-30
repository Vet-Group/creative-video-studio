// The end text the worker burns into a Marketing Studio clip, with the pinned ffmpeg on a small clip made here.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ffprobe from 'ffprobe-static';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { burnEndText, concatClips, cutShot, endTextLayout, ensureH264, probeSeconds, probeSize, probeVideoSeconds, reframeArgs, reframeClip, requireFfmpeg, sideBySide, slowFastClip, spliceClips, stillSlot, trimClip, wrapText } from './media';

const run = promisify(execFile);
let dir = '';
let source = '';

/** One frame at `t` as 8-bit grey pixels. */
async function frame(file: string, t: number): Promise<Buffer> {
  const { stdout } = await run(requireFfmpeg(), ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}
const meanDiff = (a: Buffer, b: Buffer) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
const probe = async (file: string) => JSON.parse((await run(ffprobe.path, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file])).stdout) as { format: { duration: string }; streams: { codec_type: string }[] };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cvs-media-test-'));
  source = join(dir, 'source.mp4');
  // A flat 4 s vertical clip with a tone, so any drawn pixel shows and the sound can be checked.
  await run(requireFfmpeg(), [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x4a7ab0:size=360x640:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source,
  ]);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Smart Remake cuts and joins', () => {
  test('cuts a shot silent and holds its last frame up to the length sent, trims it back, and puts two clips side by side', async () => {
    const shot = join(dir, 'shot.mp4');
    await cutShot(source, 2.5, 1.2, 2, shot); // a 1.2 s shot, sent as 2 s
    const s = await probe(shot);
    expect(Math.abs(Number(s.format.duration) - 2)).toBeLessThanOrEqual(0.1);
    expect(s.streams.map((x) => x.codec_type)).toEqual(['video']);
    expect(await probeSize(shot)).toEqual({ width: 360, height: 640 });

    const back = join(dir, 'back.mp4');
    await trimClip(shot, 1.2, back);
    expect(Math.abs(Number((await probe(back)).format.duration) - 1.2)).toBeLessThanOrEqual(0.1);

    const both = join(dir, 'both.mp4');
    await sideBySide(source, back, both);
    expect(await probeSize(both)).toEqual({ width: 720, height: 640 });
    expect(Math.abs(Number((await probe(both)).format.duration) - 1.2)).toBeLessThanOrEqual(0.1); // as long as the shorter
  });

  test('joins clips of other sizes into one silent clip at the first clip’s size', async () => {
    const wide = join(dir, 'wide.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=640x360:rate=30', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', wide]);
    const joined = join(dir, 'joined.mp4');
    await concatClips([source, wide], joined);
    expect(await probeSize(joined)).toEqual({ width: 360, height: 640 });
    // `largest`: a small first clip does not shrink a larger one, and a larger clip of the other orientation does not turn the video.
    const small = join(dir, 'small.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=180x320:rate=24', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', small]);
    const big = join(dir, 'largest.mp4');
    await concatClips([small, wide, source], big, { largest: true });
    expect(await probeSize(big)).toEqual({ width: 360, height: 640 });
    const p = await probe(joined);
    expect(Math.abs(Number(p.format.duration) - 5)).toBeLessThanOrEqual(0.2); // 4 s + 1 s
    expect(p.streams.map((s) => s.codec_type)).toEqual(['video']); // the source's tone is dropped
  });

  test('joins with sound when asked: silent clips get silence, each track cut or padded to its own clip, so the sound stays in step', async () => {
    const clip = async (name: string, video: number, tone?: number) => {
      const file = join(dir, name);
      const sound = tone === undefined ? [] : ['-f', 'lavfi', '-t', String(tone), '-i', 'sine=frequency=440:sample_rate=44100'];
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-t', String(video), '-i', 'testsrc=size=180x320:rate=24', ...sound, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...(tone === undefined ? [] : ['-c:a', 'aac']), file]);
      return file;
    };
    // Silent 1.5 s, then a tone longer than its 1 s clip, then a tone shorter than its 2 s clip, last, where ffmpeg's concat would not pad it.
    const clips = [await clip('quiet.mp4', 1.5), await clip('long-tone.mp4', 1, 3), await clip('short-tone.mp4', 2, 1)];
    const joined = join(dir, 'with-sound.mp4');
    await concatClips(clips, joined, { audio: true, timeoutMs: 60_000 });
    const streams = JSON.parse((await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,duration,sample_rate,channels', '-of', 'json', joined])).stdout).streams as { codec_type: string; duration: string; sample_rate?: string; channels?: number }[];
    const v = streams.find((s) => s.codec_type === 'video')!;
    const a = streams.find((s) => s.codec_type === 'audio')!;
    expect(Math.abs(Number(v.duration) - 4.5)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(Number(a.duration) - Number(v.duration))).toBeLessThanOrEqual(1 / 24); // within one frame
    expect([a.sample_rate, a.channels]).toEqual(['48000', 2]);
    // The tone plays where its clip plays: silence over the first clip, sound over the second and the third's first second, silence over its padded end.
    const loudness = async (from: number, seconds: number) => {
      const { stderr } = await run(requireFfmpeg(), ['-v', 'info', '-ss', String(from), '-t', String(seconds), '-i', joined, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-']);
      return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? '-inf');
    };
    expect(await loudness(0.2, 1)).toBeLessThan(-80);
    expect(await loudness(1.7, 0.6)).toBeGreaterThan(-40);
    expect(await loudness(2.7, 0.6)).toBeGreaterThan(-40);
    expect(await loudness(3.7, 0.6)).toBeLessThan(-80);

    const silent = join(dir, 'all-silent.mp4');
    await concatClips([clips[0]!, clips[0]!], silent, { audio: true });
    expect((await probe(silent)).streams.map((s) => s.codec_type)).toEqual(['video']); // no sound in, no track out
  });

  describe('crossfade joins', () => {
    const clip = async (name: string, color: string, size: string, rate: number, seconds: number, tone = false) => {
      const file = join(dir, name);
      const sound = tone ? ['-f', 'lavfi', '-t', String(seconds), '-i', 'sine=frequency=440:sample_rate=44100', '-c:a', 'aac'] : [];
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-t', String(seconds), '-i', `color=c=${color}:size=${size}:rate=${rate}`, ...sound, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
      return file;
    };
    const lengths = async (file: string) => {
      const streams = JSON.parse((await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', file])).stdout).streams as { codec_type: string; duration: string }[];
      return { video: Number(streams.find((s) => s.codec_type === 'video')?.duration), audio: Number(streams.find((s) => s.codec_type === 'audio')?.duration), kinds: streams.map((s) => s.codec_type) };
    };

    test('two clips overlap by the fade, picture and sound, and the middle of the fade is a blend of both', async () => {
      const red = await clip('xf-red.mp4', 'red', '180x320', 24, 2, true);
      const blue = await clip('xf-blue.mp4', 'blue', '180x320', 24, 2, true);
      const joined = join(dir, 'xf-two.mp4');
      await concatClips([red, blue], joined, { audio: true, fade: 0.3, timeoutMs: 60_000 });
      const l = await lengths(joined);
      expect(Math.abs(l.video - 3.7)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(l.audio - l.video)).toBeLessThanOrEqual(0.1);
      const [early, mid, late] = await Promise.all([frame(joined, 0.5), frame(joined, 1.85), frame(joined, 3)]);
      expect(meanDiff(mid, early)).toBeGreaterThan(10); // not still the first clip, as a hard cut would be at 1.85 s
      expect(meanDiff(mid, late)).toBeGreaterThan(10); // nor already the second
    });

    test('three clips of other sizes and rates, one silent and two with sound, join at the first size and lose the fade at each join', async () => {
      const wide = await clip('xf-wide.mp4', 'green', '320x180', 30, 2); // silent, landscape, 30 fps
      const tall = await clip('xf-tall.mp4', 'red', '180x320', 24, 1.5, true);
      const small = await clip('xf-small.mp4', 'blue', '90x160', 24, 2, true);
      const joined = join(dir, 'xf-three.mp4');
      await concatClips([tall, wide, small], joined, { audio: true, fade: 0.3, timeoutMs: 60_000 });
      expect(await probeSize(joined)).toEqual({ width: 180, height: 320 });
      const l = await lengths(joined);
      expect(Math.abs(l.video - 4.9)).toBeLessThanOrEqual(0.1); // 1.5 + 2 + 2 - 2 * 0.3
      expect(Math.abs(l.audio - l.video)).toBeLessThanOrEqual(0.1);
    });

    test('without sound the join is picture only; one clip passes through at its own length; a fade over half a clip is cut down to fit', async () => {
      const a = await clip('xf-a.mp4', 'red', '180x320', 24, 2);
      const b = await clip('xf-b.mp4', 'blue', '180x320', 24, 1);
      const silent = join(dir, 'xf-silent.mp4');
      await concatClips([a, b], silent, { audio: true, fade: 0.3 });
      const s = await lengths(silent);
      expect(s.kinds).toEqual(['video']);
      expect(Math.abs(s.video - 2.7)).toBeLessThanOrEqual(0.1);

      const alone = join(dir, 'xf-alone.mp4');
      await concatClips([a], alone, { audio: true, fade: 0.3 });
      expect(Math.abs((await lengths(alone)).video - 2)).toBeLessThanOrEqual(0.1);

      const brief = await clip('xf-brief.mp4', 'green', '180x320', 24, 0.4); // half of it is 0.2 s: the fade is 0.2 s
      const cut = join(dir, 'xf-brief-join.mp4');
      await concatClips([a, brief], cut, { fade: 0.3 });
      expect(Math.abs((await lengths(cut)).video - 2.2)).toBeLessThanOrEqual(0.1);
    });

    test('a join marked as a cut is a hard cut, picture and sound, while the other joins still crossfade; every join a cut is a plain concat', async () => {
      const red = await clip('cut-red.mp4', 'red', '180x320', 24, 2, true);
      const blue = await clip('cut-blue.mp4', 'blue', '180x320', 24, 2); // silent
      const green = await clip('cut-green.mp4', 'green', '180x320', 24, 2, true);
      const mixed = join(dir, 'cut-mixed.mp4');
      await concatClips([red, blue, green], mixed, { audio: true, fade: 0.3, cuts: [true, false], timeoutMs: 60_000 });
      const l = await lengths(mixed);
      expect(Math.abs(l.video - 5.7)).toBeLessThanOrEqual(0.1); // 3 * 2 - one 0.3 s crossfade
      expect(Math.abs(l.audio - l.video)).toBeLessThanOrEqual(0.1);
      const [before, after, fading] = await Promise.all([frame(mixed, 1.9), frame(mixed, 2.1), frame(mixed, 3.85)]);
      expect(meanDiff(before, await frame(red, 1))).toBeLessThan(10); // still red right before the cut
      expect(meanDiff(after, await frame(blue, 1))).toBeLessThan(10); // and blue right after it, with no blend
      expect(meanDiff(fading, await frame(blue, 1))).toBeGreaterThan(10); // the second join is a blend of blue and green
      expect(meanDiff(fading, await frame(green, 1))).toBeGreaterThan(10);

      const allCuts = join(dir, 'cut-all.mp4');
      await concatClips([red, blue, green], allCuts, { audio: true, fade: 0.3, cuts: [true, true], timeoutMs: 60_000 });
      expect(Math.abs((await lengths(allCuts)).video - 6)).toBeLessThanOrEqual(0.1);

      // Two tones cut together dip at the cut (a short fade out and in), so the jump does not click, and keep their length.
      const tones = join(dir, 'cut-tones.mp4');
      await concatClips([red, green], tones, { audio: true, fade: 0.3, cuts: [true], timeoutMs: 60_000 });
      const volume = async (at: number) =>
        Number(/mean_volume: (-?[\d.]+) dB/.exec((await run(requireFfmpeg(), ['-v', 'info', '-ss', String(at), '-t', '0.02', '-i', tones, '-af', 'volumedetect', '-f', 'null', '-'])).stderr)![1]);
      expect(await volume(1.99)).toBeLessThan((await volume(1)) - 6);
      expect(Math.abs((await lengths(tones)).audio - 4)).toBeLessThanOrEqual(0.1);
    }, 30_000); // three clips made, three joins, five frame reads and two volume reads
  });

  test('kills the join at its timeout', async () => {
    await expect(concatClips([source, source], join(dir, 'late.mp4'), { audio: true, timeoutMs: 1 })).rejects.toThrow();
  });

  test('lays remade parts over their spans of the source, at its size and length, and keeps its sound', async () => {
    const red = join(dir, 'red.mp4'); // a remade part: silent, at another rate and shorter than its span; its size is the cut's
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=360x640:rate=30', '-t', '0.8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', red]);
    const green = join(dir, 'green.mp4'); // smaller, longer than its span, and the last part reaches the end
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:size=180x320:rate=24', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', green]);
    const full = join(dir, 'full.mp4');
    await spliceClips(source, [{ start: 1, seconds: 1, clip: red }, { start: 3, seconds: 1, clip: green }], full);
    expect(await probeSize(full)).toEqual({ width: 360, height: 640 });
    const p = await probe(full);
    expect(Math.abs(Number(p.format.duration) - 4)).toBeLessThanOrEqual(0.15);
    expect(p.streams.map((s) => s.codec_type).sort()).toEqual(['audio', 'video']);
    const [before, inRed, between, inGreen] = await Promise.all([0.5, 1.5, 2.5, 3.5].map((t) => frame(full, t)));
    const src = await frame(source, 0.5);
    expect(meanDiff(before!, src)).toBeLessThan(4); // untouched spans are the source
    expect(meanDiff(between!, src)).toBeLessThan(4);
    expect(meanDiff(inRed!, src)).toBeGreaterThan(10); // a remade span is the part, held over its whole second
    expect(meanDiff(inGreen!, src)).toBeGreaterThan(10);
  }, 30_000); // four ffmpeg runs and four frame reads

  test('keeps every part on its own frames of the source, with no drift over many short spans', async () => {
    // Many spans that do not fall on 24 fps frame lines: rounding each span on its own used to add up and slide the later parts off their sound.
    const long = join(dir, 'long.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x4a7ab0:size=160x288:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', long]);
    const red = join(dir, 'red-short.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=160x288:rate=30', '-t', '0.6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', red]);
    const parts = Array.from({ length: 10 }, (_, i) => ({ start: 0.229 + i * 0.731, seconds: 0.271, clip: red }));
    const full = join(dir, 'many.mp4');
    await spliceClips(long, parts, full);
    // Each output frame's mean V (red is high, the blue source is low), so the red runs show where each part landed.
    const { stdout } = await run(ffprobe.path, ['-v', 'error', '-f', 'lavfi', '-i', `movie=${full.replaceAll('\\', '/').replace(':', '\\\\:')},signalstats`, '-show_entries', 'frame_tags=lavfi.signalstats.VAVG', '-of', 'csv=p=0'], { maxBuffer: 16 * 1024 * 1024 });
    const isRed = stdout.trim().split(/\r?\n/).map((v) => Number(v) > 160);
    expect(isRed.length).toBe(Math.round(8 * 24));
    const runs: [number, number][] = [];
    isRed.forEach((r, f) => {
      if (r && !isRed[f - 1]) runs.push([f, f + 1]);
      else if (r) runs.at(-1)![1] = f + 1;
    });
    expect(runs).toEqual(parts.map((p) => [Math.round(p.start * 24), Math.round((p.start + p.seconds) * 24)]));
  }, 30_000);
});

describe('the end text', () => {
  test('wraps at spaces, cuts a word longer than a line, and fits 60 characters in at most 3 lines on a vertical clip', () => {
    expect(wrapText('Giảm giá  50% hôm nay', 9)).toEqual(['Giảm giá', '50% hôm', 'nay']);
    expect(wrapText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    const text = 'Ưu đãi cuối tuần: mua 1 tặng 1, giao hàng miễn phí toàn quốc!';
    for (const [w, h] of [[720, 1280], [1280, 720], [720, 720]] as const) {
      const { size, lines } = endTextLayout(text, w, h);
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(lines.join(' ')).toBe(text);
      expect(size).toBeGreaterThanOrEqual(Math.min(w, h) * 0.035);
    }
  });

  test('is drawn over the last 2 s only, keeping the length and the sound', async () => {
    for (const position of ['bottom', 'middle', 'top'] as const) {
      const out = join(dir, `${position}.mp4`);
      // Quotes, a colon, a backslash and %{...} must come out as plain text, not filter syntax.
      await burnEndText(source, out, `Đặt ngay hôm nay: giảm 50% 'ưu đãi' \\ %{pts}`, position);
      const [before, after] = await Promise.all([probe(source), probe(out)]);
      expect(Math.abs(Number(after.format.duration) - Number(before.format.duration))).toBeLessThanOrEqual(0.2);
      expect(after.streams.map((s) => s.codec_type).sort()).toEqual(['audio', 'video']);
      expect(meanDiff(await frame(source, 1), await frame(out, 1))).toBeLessThan(1.5); // early frames are untouched, bar re-encoding
      expect(meanDiff(await frame(source, 3.5), await frame(out, 3.5))).toBeGreaterThan(4); // the band and the text in the last 2 s
    }
  });
});

describe("a video's real length", () => {
  test('comes from its packets, not the MP4 header the uploader writes, and a trimmed copy reads as trimmed', async () => {
    expect(await probeVideoSeconds(source)).toBeCloseTo(4, 1);
    // The same clip with its movie header (mvhd) claiming 1 s, as the upload's length reader would see it.
    const bytes = await readFile(source);
    const at = bytes.indexOf('mvhd');
    bytes.writeUInt32BE(bytes.readUInt32BE(at + 16), at + 20); // version 0: timescale at +16, duration at +20
    const lying = join(dir, 'lying.mp4');
    await writeFile(lying, bytes);
    expect(await probeSeconds(lying)).toBeCloseTo(1, 1);
    expect(await probeVideoSeconds(lying)).toBeCloseTo(4, 1);
    // A stream copy cut to 2 s keeps the cut frames behind an edit list; the length played is still 2 s.
    const trimmed = join(dir, 'trimmed.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-ss', '1', '-t', '2', '-i', source, '-c', 'copy', trimmed]);
    expect(await probeVideoSeconds(trimmed)).toBeCloseTo(2, 0);
  });
});

test('still cuts share four ffmpeg slots across calls, keep their order, and free a slot when a cut fails', async () => {
  let active = 0;
  let most = 0;
  const cut = (v: number, fail = false) => async () => {
    most = Math.max(most, ++active);
    await new Promise((done) => setTimeout(done, 10));
    active--;
    if (fail) throw new Error(`cut ${v}`);
    return v;
  };
  // Two scene picks at once, ten stills each, one of which fails.
  const a = Promise.all(Array.from({ length: 10 }, (_, i) => stillSlot(cut(i))));
  const b = Promise.allSettled(Array.from({ length: 10 }, (_, i) => stillSlot(cut(10 + i, i === 3))));
  expect(await a).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect((await b).filter((r) => r.status === 'rejected')).toHaveLength(1);
  expect(most).toBe(4);
  most = 0;
  expect(await Promise.all([1, 2, 3, 4, 5].map((v) => stillSlot(cut(v))))).toEqual([1, 2, 3, 4, 5]); // all four slots came back
  expect(most).toBe(4);
});

describe('H.264 for every stored clip', () => {
  const codecs = async (file: string) => (JSON.parse((await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', file])).stdout) as { streams: { codec_type: string; codec_name: string }[] }).streams.map((s) => `${s.codec_type}:${s.codec_name}`);
  /** A 2 s 320x240 clip with a tone, 10-bit HEVC as fal returns it, or any other encoder given. */
  const make = async (name: string, video: string[]) => {
    const file = join(dir, name);
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '2', ...video, '-c:a', 'aac', '-shortest', file]);
    return file;
  };

  test('converts an HEVC clip to H.264 at the same size and length, keeping its AAC sound', async () => {
    const hevc = await make('hevc.mp4', ['-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error']);
    expect(await codecs(hevc)).toContain('video:hevc');
    const out = join(dir, 'hevc-h264.mp4');
    const failures: unknown[] = [];
    expect(await ensureH264(hevc, out, { onFail: (e) => failures.push(e) })).toBe(out);
    expect(failures).toEqual([]);
    expect(await codecs(out)).toEqual(['video:h264', 'audio:aac']);
    expect(await probeSize(out)).toEqual(await probeSize(hevc));
    expect(Math.abs((await probeSeconds(out)) - (await probeSeconds(hevc)))).toBeLessThan(0.1);
  });

  test('converts a 10-bit or 4:2:2 H.264 clip, which browsers cannot play either, and leaves yuvj420p alone', async () => {
    for (const pix of ['yuv420p10le', 'yuv422p']) {
      const odd = await make(`odd-${pix}.mp4`, ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', pix]);
      const out = join(dir, `odd-${pix}-out.mp4`);
      expect(await ensureH264(odd, out)).toBe(out);
      expect((await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt', '-of', 'csv=p=0', out])).stdout.trim()).toBe('h264,yuv420p');
    }
    const full = await make('full-range.mp4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-vf', 'scale=in_range=tv:out_range=pc,format=yuvj420p']);
    expect(await ensureH264(full, join(dir, 'full-out.mp4'))).toBe(full);
  });

  test('leaves an H.264 clip as it is, byte for byte', async () => {
    const h264 = await make('plain.mp4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
    const out = join(dir, 'plain-copy.mp4');
    expect(await ensureH264(h264, out)).toBe(h264);
    await expect(readFile(out)).rejects.toThrow();
  });

  test('keeps the original, and says why, when the conversion times out or the clip cannot be read', async () => {
    const hevc = await make('hevc2.mp4', ['-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error']);
    const failures: unknown[] = [];
    expect(await ensureH264(hevc, join(dir, 'late.mp4'), { timeoutMs: 1, onFail: (e) => failures.push(e) })).toBe(hevc); // ffmpeg is killed at the timeout
    const junk = join(dir, 'junk.mp4');
    await writeFile(junk, 'not a video');
    expect(await ensureH264(junk, join(dir, 'junk-out.mp4'), { onFail: (e) => failures.push(e) })).toBe(junk);
    expect(failures).toHaveLength(2);
  });

  test('throws, and writes nothing, when the worker is stopping, so the clip is not kept as HEVC for good', async () => {
    const hevc = await make('hevc3.mp4', ['-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error']);
    const out = join(dir, 'stopped.mp4');
    const failures: unknown[] = [];
    await expect(ensureH264(hevc, out, { signal: AbortSignal.abort(), onFail: (e) => failures.push(e) })).rejects.toThrow();
    expect(failures).toEqual([]);
    await expect(readFile(out)).rejects.toThrow();
  });
});

describe('Đổi khung (reframe)', () => {
  /** The frame size and the fill a reframe of a `width` x `height` clip asks ffmpeg for. */
  const frameOf = (width: number, height: number, ratio: Parameters<typeof reframeArgs>[3], fill: Parameters<typeof reframeArgs>[4] = 'black') => {
    const args = reframeArgs('in.mp4', 'out.mp4', { width, height, seconds: 5, audio: false }, ratio, fill);
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    return graph.match(fill === 'black' ? /pad=(\d+):(\d+):/ : /crop=(\d+):(\d+),/)!.slice(1).join('x');
  };

  test('takes the long side as the frame height (at most 1920 px), the ratio for the width, and rounds both down to even', () => {
    expect(frameOf(1920, 1080, '9:16')).toBe('1080x1920'); // 16:9 into 9:16
    expect(frameOf(1080, 1920, '1:1')).toBe('1920x1920'); // 9:16 into 1:1
    expect(frameOf(1024, 1024, '4:5')).toBe('818x1024'); // 1:1 into 4:5: 819.2 rounded down to even
    expect(frameOf(1023, 575, '9:16')).toBe('574x1022'); // odd sides
    expect(frameOf(3840, 2160, '4:5', 'blur')).toBe('1536x1920'); // over the cap
    expect(frameOf(1080, 1920, '9:16')).toBe('1080x1920'); // already the shape: only the sound changes
  });

  test('fits the clip inside without cropping it, over a blurred cover of itself or black, and treats the sound only when there is some', () => {
    const blur = reframeArgs('in.mp4', 'out.mp4', { width: 1920, height: 1080, seconds: 5, audio: true }, '9:16', 'blur');
    const graph = blur[blur.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('[b]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fg]');
    expect(graph).toContain('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=54,eq=brightness=-0.15');
    expect(graph).toContain('[bg][fg]overlay=(W-w)/2:(H-h)/2[v]');
    expect(blur.join(' ')).toContain('-map 0:a:0 -af loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=out:st=4.700:d=0.3 -c:a aac');
    expect(blur.join(' ')).toContain('-pix_fmt yuv420p -movflags +faststart out.mp4');
    // Hiss under QUIET_LUFS keeps its level and only fades; NaN (no reading) still gets loudnorm.
    const hiss = reframeArgs('in.mp4', 'out.mp4', { width: 1920, height: 1080, seconds: 5, audio: true, lufs: -69.4 }, '9:16', 'black');
    expect(hiss.join(' ')).toContain('-map 0:a:0 -af afade=t=out:st=4.700:d=0.3 -c:a aac');
    expect(reframeArgs('in.mp4', 'out.mp4', { width: 1920, height: 1080, seconds: 0.2, audio: true, lufs: -69.4 }, '9:16', 'black').join(' ')).toContain('-map 0:a:0 -c:a aac');
    expect(reframeArgs('in.mp4', 'out.mp4', { width: 1920, height: 1080, seconds: 5, audio: true, lufs: Number.NaN }, '9:16', 'black').join(' ')).toContain('-af loudnorm=');
    const silent = reframeArgs('in.mp4', 'out.mp4', { width: 1920, height: 1080, seconds: 5, audio: false }, '1:1', 'black');
    expect(silent.join(' ')).not.toMatch(/0:a|loudnorm|-c:a/);
  });

  test('with the pinned ffmpeg: a vertical clip with sound into 1:1 and 4:5 at -14 LUFS fading out, and a silent wide one into 9:16 staying silent', async () => {
    const square = join(dir, 'square.mp4');
    await reframeClip(source, square, '1:1', 'blur');
    expect(await probeSize(square)).toEqual({ width: 640, height: 640 });
    expect((await probe(square)).streams.map((s) => s.codec_type)).toEqual(['video', 'audio']);
    const volume = async (args: string[]) => Number((await run(requireFfmpeg(), ['-hide_banner', ...args, '-i', square, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'])).stderr.match(/max_volume: (-?[\d.]+) dB/)![1]);
    expect(await volume(['-sseof', '-0.03'])).toBeLessThan((await volume(['-ss', '1', '-t', '1'])) - 12); // the last 30 ms, faded, against the middle
    const { stderr } = await run(requireFfmpeg(), ['-hide_banner', '-i', square, '-map', '0:a', '-af', 'ebur128', '-f', 'null', '-']);
    expect(Number([...stderr.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1)![1])).toBeCloseTo(-14, 0); // the summary, after the running readings

    const portrait = join(dir, 'portrait.mp4');
    await reframeClip(source, portrait, '4:5', 'black');
    expect(await probeSize(portrait)).toEqual({ width: 512, height: 640 });

    // Faint hiss stays faint rather than being lifted to -14 LUFS.
    const hissy = join(dir, 'hiss.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=180x320:rate=24', '-f', 'lavfi', '-i', 'anoisesrc=a=0.0005:c=white', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', hissy]);
    const hissOut = join(dir, 'hiss-out.mp4');
    await reframeClip(hissy, hissOut, '1:1', 'black');
    const hissLevel = (await run(requireFfmpeg(), ['-hide_banner', '-i', hissOut, '-map', '0:a', '-af', 'ebur128', '-f', 'null', '-'])).stderr;
    expect(Number([...hissLevel.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1)![1])).toBeLessThan(-50);

    const wide = join(dir, 'wide-silent.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', wide]);
    const tall = join(dir, 'tall.mp4');
    await reframeClip(wide, tall, '9:16', 'blur');
    expect(await probeSize(tall)).toEqual({ width: 180, height: 320 });
    expect((await probe(tall)).streams.map((s) => s.codec_type)).toEqual(['video']);
  }, 60_000);
});

describe('an input clip faster than the models take', () => {
  test('is re-encoded at 30 fps with its size, length and sound kept; a 24 fps clip or an unreadable file passes untouched', async () => {
    const fast = join(dir, 'fast.mov');
    await run(requireFfmpeg(), [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=97', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-shortest', fast,
    ]);
    const sent = await slowFastClip(new Uint8Array(await readFile(fast)), 'video/quicktime');
    expect(sent.contentType).toBe('video/mp4');
    const out = join(dir, 'slowed.mp4');
    await writeFile(out, sent.bytes);
    const { streams } = JSON.parse((await run(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,avg_frame_rate,width,height', '-of', 'json', out])).stdout) as { streams: { codec_type: string; codec_name: string; avg_frame_rate: string; width?: number; height?: number }[] };
    expect(streams.find((s) => s.codec_type === 'video')).toMatchObject({ codec_name: 'h264', avg_frame_rate: '30/1', width: 360, height: 640 });
    expect(streams.find((s) => s.codec_type === 'audio')?.codec_name).toBe('aac');
    expect(await probeVideoSeconds(out)).toBeCloseTo(2, 1);
    const shot = join(dir, 'fast-shot.mp4');
    await cutShot(fast, 0, 1, 2, shot); // a Smart Remake shot of it is cut at 60 fps at most
    expect((await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate', '-of', 'csv=p=0', shot])).stdout.trim()).toBe('60/1');

    // A copy over the size a model takes fails the job before it is paid for.
    await expect(slowFastClip(new Uint8Array(await readFile(fast)), 'video/quicktime', { maxBytes: 1000 })).rejects.toThrow(/MB once slowed to 30 fps/);

    const normal = new Uint8Array(await readFile(source));
    expect((await slowFastClip(normal, 'video/mp4')).bytes).toBe(normal);
    const junk = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await slowFastClip(junk, 'video/mp4')).toEqual({ bytes: junk, contentType: 'video/mp4' });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^worker: could not read an input clip's frame rate, so it is sent as it is: (?!Command failed)./));
    } finally {
      warn.mockRestore();
    }
    // A playlist is never read as one: the file is opened only as MP4/MOV, so it fails the probe and passes as it came, its URL never fetched.
    const playlist = new TextEncoder().encode('#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://127.0.0.1:9/x.ts\n#EXT-X-ENDLIST\n');
    expect((await slowFastClip(playlist, 'video/mp4')).bytes).toBe(playlist);
  });

  test('keeps a clip with an odd side, one pixel row shorter (4:2:0 needs even sides)', async () => {
    const odd = join(dir, 'odd.mp4');
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=721x1281:rate=97', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p', odd]);
    const out = join(dir, 'odd-slowed.mp4');
    await writeFile(out, (await slowFastClip(new Uint8Array(await readFile(odd)), 'video/mp4')).bytes);
    expect(JSON.parse((await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate', '-of', 'json', out])).stdout).streams[0]).toMatchObject({ width: 720, height: 1280, avg_frame_rate: '30/1' });
  });

  test.each([
    ['PQ', ['-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc']],
    ['HLG', ['-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc']],
    ['PQ tagged with its transfer only', ['-color_trc', 'smpte2084']],
  ])('tone-maps an HDR (%s) clip to 8-bit SDR BT.709', async (name, tags) => {
    const hdr = join(dir, `hdr-${name.length}.mov`);
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=120', '-t', '1', '-vf', 'format=yuv420p10le', '-c:v', 'libx264', '-preset', 'ultrafast', ...tags, hdr]);
    const out = join(dir, `hdr-${name.length}-slowed.mp4`);
    await writeFile(out, (await slowFastClip(new Uint8Array(await readFile(hdr)), 'video/quicktime')).bytes);
    expect(JSON.parse((await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_range,color_space,color_transfer,color_primaries,avg_frame_rate', '-of', 'json', out])).stdout).streams[0])
      .toMatchObject({ pix_fmt: 'yuv420p', color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709', avg_frame_rate: '30/1' });
  });
});
