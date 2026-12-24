// A video provider that bills nothing: submit gives the job a copy of a one-second sample MP4 and it "finishes" runMs later (an image provider follows below).
// The job id carries everything status() needs, so a job survives a worker restart. The model config is marked mock.
import { execFile } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { ImageProvider, VideoProvider } from '@cvs/core/providers';
import { requireFfmpeg } from './media';

const run = promisify(execFile);
const SIZES = { '9:16': '720x1280', '1:1': '720x720', '16:9': '1280x720' } as const;
/** A prompt containing this ends the mock job as failed, so tests can reach the failure path. */
export const MOCK_FAIL = 'MOCK_FAIL';

/**
 * One sample file per `name`, cut by ffmpeg once and copied for every job after: the samples are identical, and on a loaded CI machine one encode has held jobs in
 * `submitting` for 53 s (E2E run 51509398782). A failed encode is forgotten, so the next job tries again.
 */
function sampleFiles(dir: string, ext: string) {
  const made = new Map<string, Promise<string>>();
  return async (name: string, args: string[], id: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
    let sample = made.get(name);
    if (!sample) {
      const file = join(dir, `sample-${crypto.randomUUID()}.${ext}`);
      sample = run(requireFfmpeg(), ['-y', '-v', 'error', ...args, file]).then(() => file);
      made.set(name, sample);
      sample.catch(() => made.delete(name));
    }
    await copyFile(await sample, join(dir, `${id}.${ext}`));
  };
}

export function createMockProvider(opts: { runMs: number; dir?: string }): VideoProvider {
  const dir = opts.dir ?? join(tmpdir(), 'cvs-mock-provider');
  const cut = sampleFiles(dir, 'mp4');
  return {
    async submit(req) {
      const id = crypto.randomUUID();
      const outcome = req.prompt.includes(MOCK_FAIL) ? 'fail' : 'ok';
      const size = SIZES[req.ratio === 'auto' ? '9:16' : req.ratio];
      await cut(size, ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], id);
      return { providerJobId: `mock:${Date.now() + opts.runMs}:${outcome}:${id}` };
    },
    async status(job) {
      const [, readyAt, outcome, id] = job.providerJobId.split(':');
      if (Date.now() < Number(readyAt)) return { state: 'running' };
      if (outcome === 'fail') return { state: 'failed', error: 'mock provider failure', costUsd: 0, costSource: 'estimate' };
      return { state: 'succeeded', outputUrl: pathToFileURL(join(dir, `${id}.mp4`)).href, costUsd: 0, costSource: 'estimate' };
    },
    async cancel() {
      return { supported: true };
    },
  };
}

/** The same for images: submit copies a one-frame PNG in the job's ratio ('auto' is square), and the job "finishes" runMs later. A mock job books 0 in the ledger. */
export function createMockImageProvider(opts: { runMs: number; dir?: string }): ImageProvider {
  const dir = opts.dir ?? join(tmpdir(), 'cvs-mock-provider');
  const cut = sampleFiles(dir, 'png');
  return {
    async submit(req) {
      const id = crypto.randomUUID();
      const outcome = req.prompt.includes(MOCK_FAIL) ? 'fail' : 'ok';
      const [w, h] = req.ratio === 'auto' ? [1, 1] : req.ratio.split(':').map(Number);
      const size = `${w! * 64}x${h! * 64}`;
      await cut(size, ['-f', 'lavfi', '-i', `testsrc2=size=${size}`, '-frames:v', '1'], id);
      return { providerJobId: `mock:${Date.now() + opts.runMs}:${outcome}:${id}` };
    },
    async status(job) {
      const [, readyAt, outcome, id] = job.providerJobId.split(':');
      if (Date.now() < Number(readyAt)) return { state: 'running' };
      if (outcome === 'fail') return { state: 'failed', error: 'mock provider failure', costUsd: 0, costSource: 'estimate' };
      return { state: 'succeeded', outputUrl: pathToFileURL(join(dir, `${id}.png`)).href, costUsd: 0, costSource: 'estimate' };
    },
    async cancel() {
      return { supported: true };
    },
  };
}
