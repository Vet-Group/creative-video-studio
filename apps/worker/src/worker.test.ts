// The worker against a disposable database and bucket on the compose Postgres and MinIO (`pnpm services:up`), with the mock provider.
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DeleteBucketCommand, DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { Enhancer } from '@cvs/core/enhance';
import { cancelQueued, reserve, withTransaction } from '@cvs/core/ledger';
import { dailyClips } from '@cvs/core/limits';
import { ImageReadError, ProviderHttpError } from '@cvs/core/providers/http';
import { createVertexImageProvider } from '@cvs/core/providers/vertex';
import type { ImageProvider, ImageSubmitRequest, ProviderStatus, SubmitRequest, VideoProvider } from '@cvs/core/providers';
import { QC_TIMEOUT_MS, type QcChecker } from '@cvs/core/qc';
import { QC_QUEUE_OPTIONS, STORYBOARD_QUEUE, storyboardSendOptions, TURNTABLE_QUEUE, turntableKey, VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS, videoSendOptions } from '@cvs/core/queue';
import type { StoryboardScene } from '@cvs/core/storyboard';
import { createDb, createPool } from '@cvs/db/client';
import { createTestDatabase } from '@cvs/db/testing';
import ffprobe from 'ffprobe-static';
import { PgBoss } from 'pg-boss';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { backfillDurations } from './durations';
import { faceMatch } from './face';
import { closestRatio, ensureH264, requireFfmpeg } from './media';
import { createMockImageProvider, createMockProvider, MOCK_FAIL } from './mock-provider';
import { backfillPreviews } from './preview';
import { bucketName, deleteObject, ensureBucket, getObject, hasObject, putObject, s3 } from './storage';
import { fakeStoryboardWriter } from './storyboard';
import { DEFAULT_OPTIONS, type RunningWorker, startWorker, type WorkerOptions } from './worker';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
// The real ensureH264, wrapped so one test can make it fail for real (a 1 ms timeout kills ffprobe).
vi.mock('./media', async (importOriginal) => {
  const media = await importOriginal<typeof import('./media')>();
  return { ...media, ensureH264: vi.fn(media.ensureH264) };
});

// The real faceMatch, wrapped so one test can make it fail.
vi.mock('./face', async (importOriginal) => {
  const face = await importOriginal<typeof import('./face')>();
  return { ...face, faceMatch: vi.fn(face.faceMatch) };
});

const testDb = await createTestDatabase();
process.env.S3_BUCKET = `cvs-test-${randomBytes(6).toString('hex')}`;
const pool = createPool(testDb.url, 10);
const boss = new PgBoss({ connectionString: testDb.url, max: 3 });
const mockDir = join(tmpdir(), `cvs-mock-${randomBytes(6).toString('hex')}`);

const FAST: Partial<WorkerOptions> = { admissionSleepMs: 100, waitPollMs: 100, reconcileEveryMs: 200, heartbeatEveryMs: 200, resendAfterMs: 0, pollingIntervalSeconds: 0.5, drainMs: 500, saveIdRetryMs: [100, 100, 100, 100, 100, 100] };
const workers: RunningWorker[] = [];
const run = promisify(execFile);

beforeAll(async () => {
  await ensureBucket();
  await boss.start();
  await boss.createQueue(VIDEO_QUEUE, VIDEO_QUEUE_OPTIONS);
  for (const u of ['u1', 'u2', 'u3']) await pool.query(`insert into users (id, email, name) values ($1, $1 || '@example.test', $1)`, [u]);
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
     values ('mock-sample', 'mock', 'mock', 'Mock', '{9:16,1:1}', '{5,10}', 4, '720p', 0.1, '{}', true)`,
  );
  await pool.query(
    `insert into model_configs (id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, image_prices, sources, enabled)
     values ('mock-image', 'mock', 'mock', 'Mock image', 'image', '{image,try_on}', '{auto,1:1,3:4}', '{}', 4, '{"1K": "0.1500", "2K": "0.3000"}', '{}', true)`,
  );
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
});

afterAll(async () => {
  try {
    const Bucket = bucketName();
    const { Contents = [] } = await s3().send(new ListObjectsV2Command({ Bucket }));
    if (Contents.length > 0) await s3().send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: Contents.flatMap(({ Key }) => (Key ? [{ Key }] : [])) } }));
    await s3().send(new DeleteBucketCommand({ Bucket }));
    await boss.stop({ graceful: false });
    await pool.end();
    await rm(mockDir, { recursive: true, force: true });
  } finally {
    await testDb.drop();
  }
});

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A queued job with its estimate booked (not yet sent to pg-boss). */
async function newJob(userId: string, o: { prompt?: string; estimate?: string; isMock?: boolean; provider?: string; model?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, is_mock, workspace_id) values ($1, $2, 'team-unassigned', $6, $4, $3, '9:16', 5, '{}', $5, 'ws_vet')`,
    [id, userId, o.prompt ?? 'a product', o.provider ?? 'mock', o.isMock ?? false, o.model ?? 'mock-sample'],
  );
  await withTransaction(pool, (tx) => reserve(tx, id, o.estimate ?? '1.5000'));
  return id;
}

const send = (jobId: string, userId: string, group = userId) => boss.send(VIDEO_QUEUE, { jobId }, { ...videoSendOptions(userId, jobId), group: { id: group } });
const job = async (id: string) => (await pool.query('select * from jobs where id = $1', [id])).rows[0];
const status = async (id: string) => (await job(id)).status as string;
const costs = async (id: string) => (await pool.query(`select kind, usd::text as usd, is_final from cost_entries where job_id = $1 order by id`, [id])).rows;
const total = async (id: string) => (await pool.query(`select usd::text, is_final from job_costs where job_id = $1`, [id])).rows[0];

/** The mock provider, counting submits. */
function counting(runMs: number, wrap?: (inner: VideoProvider) => VideoProvider) {
  const inner = createMockProvider({ runMs, dir: mockDir });
  const base: VideoProvider = { ...inner, async submit(req) { counting.submits++; return inner.submit(req); } };
  return wrap ? wrap(base) : base;
}
counting.submits = 0;

async function start(provider: VideoProvider, options: Partial<WorkerOptions> = {}): Promise<RunningWorker> {
  const w = await startWorker({ pool, connectionString: testDb.url, providers: { mock: provider }, options: { ...FAST, ...options } });
  workers.push(w);
  return w;
}

describe('run timeout', () => {
  test('outlasts the slowest measured render: BytePlus Seedance 2.0 took 627 s for one 5 s clip (2026-11-04 canary)', () => {
    expect(DEFAULT_OPTIONS.runTimeoutMs).toBe(20 * 60_000);
    expect(DEFAULT_OPTIONS.runTimeoutMs).toBeGreaterThan(627_000);
  });

  test('systemd waits longer for the worker to stop than the worker waits for its submits in flight', async () => {
    const unit = await readFile(new URL('../../../deploy/linux/cvs-worker.service', import.meta.url), 'utf8');
    expect(Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)?.[1]) * 1000).toBeGreaterThan(DEFAULT_OPTIONS.drainMs);
  });

  test("saving a submitted job's provider id is tried for about a minute, which a stop's drain outlasts", () => {
    const retryMs = DEFAULT_OPTIONS.saveIdRetryMs.reduce((a, b) => a + b, 0);
    expect(retryMs).toBe(60_000);
    expect(DEFAULT_OPTIONS.drainMs).toBeGreaterThan(retryMs);
  });
});

describe('the mock lifecycle', () => {
  test('runs a job from queued to succeeded, with the output and poster in MinIO and nothing billed', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    const worker = await start(counting(1_500));
    await send(id, 'u1');

    const seen = new Set<string>();
    await waitFor('the job to succeed', async () => {
      seen.add(await status(id));
      return seen.has('succeeded');
    });
    expect(seen).toContain('running');

    const j = await job(id);
    expect(j.provider_job_id).toMatch(/^mock:/);
    expect(j.claimed_by).toBe(worker.id);
    expect(j.started_at).not.toBeNull();
    expect(j.finished_at).not.toBeNull();
    const assets = (await pool.query(`select id, kind, mime, bytes, width, height, s3_key, owner_id from assets where id in ($1, $2) order by mime desc`, [j.output_asset_id, j.poster_asset_id])).rows;
    expect(assets.map((a) => [a.id, a.kind, a.mime, a.owner_id])).toEqual([
      [j.output_asset_id, 'output', 'video/mp4', 'u1'],
      [j.poster_asset_id, 'output', 'image/jpeg', 'u1'],
    ]);
    expect(Math.min(assets[0].width, assets[0].height)).toBeGreaterThanOrEqual(720);
    for (const a of assets) {
      const head = await s3().send(new HeadObjectCommand({ Bucket: bucketName(), Key: a.s3_key }));
      expect(head.ContentLength).toBe(a.bytes);
      expect(a.bytes).toBeGreaterThan(0);
    }
    expect(counting.submits).toBe(1);
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'actual_adjustment']);
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true }); // a non-mock job keeps the larger of the estimate and the cost
    expect((await pool.query('select count(*)::int as n from worker_heartbeat where worker_id = $1', [worker.id])).rows[0].n).toBe(1);
  });

  test('releases the estimate when the provider fails the job without billing', async () => {
    const id = await newJob('u1', { prompt: `a product ${MOCK_FAIL}` });
    await start(counting(300));
    await send(id, 'u1');
    await waitFor('the job to fail', async () => (await status(id)) === 'failed');
    expect((await job(id)).error).toBe('mock provider failure');
    expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '1.5000'], ['release', '-1.5000']]);
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
  });

  test('times a job out after the run limit, keeps its estimate, and delivers the clip when the provider finishes late', async () => {
    const id = await newJob('u1');
    await start(counting(2_500), { runTimeoutMs: 600 });
    await send(id, 'u1');
    await waitFor('the job to time out', async () => (await status(id)) === 'timed_out');
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: false });
    await waitFor('the late result', async () => (await total(id)).is_final);
    const j = await job(id);
    expect([j.status, j.error]).toEqual(['succeeded', null]);
    expect(j.output_asset_id).not.toBeNull(); // the clip the provider billed is delivered, so nobody pays for it a second time
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true }); // with no reported cost it keeps the estimate, as settle does
  });

  test('books 0 USD for a mock job, from the estimate to the settlement', async () => {
    const id = await newJob('u1', { isMock: true, estimate: '1.5000' });
    await start(counting(300));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.0000'], ['actual_adjustment', '0.0000']]);
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
  });

  test('fails a sub-720p output but keeps the estimate of a non-mock job, because the provider rendered and billed it', async () => {
    const small = join(mockDir, `${randomUUID()}-small.mp4`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', small]);
    const id = await newJob('u1', { estimate: '1.5000' });
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: pathToFileURL(small).href, costUsd: 0, costSource: 'estimate' }) })));
    await send(id, 'u1');
    await waitFor('the job to fail', async () => (await status(id)) === 'failed');
    expect((await job(id)).error).toMatch(/320x240, below 720p/);
    expect((await job(id)).output_asset_id).toBeNull();
    expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '1.5000'], ['actual_adjustment', '0.0000']]); // not a release of -1.5000
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true });
  });

  test('stores an HEVC output as H.264 with its size and length, and an H.264 output as it came', async () => {
    await mkdir(mockDir, { recursive: true });
    const clip = async (encoder: string[]) => {
      const file = join(mockDir, `${randomUUID()}-${encoder[0]}.mp4`);
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '1', '-c:v', ...encoder, '-pix_fmt', 'yuv420p', file]);
      return file;
    };
    const hevc = await clip(['libx265', '-x265-params', 'log-level=error']);
    const plain = await clip(['libx264', '-preset', 'ultrafast']);
    let output = hevc;
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: pathToFileURL(output).href, costUsd: 0, costSource: 'estimate' }) })));
    const stored = async (id: string) => {
      await send(id, 'u1');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      const a = (await pool.query('select s3_key, bytes, width, height, duration_ms from assets where id = $1', [(await job(id)).output_asset_id])).rows[0];
      return { ...a, data: Buffer.from(await getObject(a.s3_key)) };
    };
    const converted = await stored(await newJob('u1'));
    const file = join(mockDir, `${randomUUID()}-stored.mp4`);
    await writeFile(file, converted.data);
    const codec = (await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file])).stdout.trim();
    expect([codec, converted.width, converted.height, converted.bytes, converted.duration_ms]).toEqual(['h264', 720, 1280, converted.data.length, 1000]);
    output = plain;
    const untouched = await stored(await newJob('u2'));
    expect(untouched.data.equals(await readFile(plain))).toBe(true);
  });

  test('a shutdown during the H.264 conversion leaves the job running with nothing stored, charged once; the next worker delivers it converted', async () => {
    await mkdir(mockDir, { recursive: true });
    const hevcFile = join(mockDir, `${randomUUID()}-stop.mp4`);
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '1', '-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error', hevcFile]);
    const id = await newJob('u1', { estimate: '1.5000' });
    let first: RunningWorker | undefined;
    let stopped: Promise<void> | undefined;
    const provider = counting(300, (inner) => ({
      ...inner,
      status: async (pj) => {
        if ((await inner.status(pj)).state === 'running') return { state: 'running' };
        if (first && !stopped) stopped = first.stop(); // the worker is told to stop as the clip is about to be converted
        return { state: 'succeeded', outputUrl: pathToFileURL(hevcFile).href, costUsd: 0, costSource: 'estimate' };
      },
    }));
    first = await start(provider);
    await send(id, 'u1');
    await waitFor('the first worker to stop', async () => !!stopped);
    await stopped;
    expect(await status(id)).toBe('running');
    expect((await job(id)).output_asset_id).toBeNull();
    expect((await pool.query(`select count(*)::int as n from assets where owner_id = 'u1' and kind = 'output' and filename like $1`, [`video-${id.slice(0, 8)}%`])).rows[0].n).toBe(0);
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: false });
    await start(provider);
    await waitFor('the next worker to deliver the job', async () => (await status(id)) === 'succeeded');
    const a = (await pool.query('select s3_key from assets where id = $1', [(await job(id)).output_asset_id])).rows[0];
    const file = join(mockDir, `${randomUUID()}-stop-stored.mp4`);
    await writeFile(file, Buffer.from(await getObject(a.s3_key)));
    expect((await run(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file])).stdout.trim()).toBe('h264');
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'actual_adjustment']); // one estimate, one settlement
    expect((await job(id)).error).toBeNull();
  });

  test("the provider's queue place is kept on the running job while it queues there, updated as it moves, and cleared once it runs", async () => {
    const id = await newJob('u1');
    let answer: ProviderStatus = { state: 'queued', queuePosition: 2 };
    await start(counting(300, (inner) => ({ ...inner, status: async () => answer })));
    await send(id, 'u1');
    await waitFor('the queue place', async () => (await job(id)).provider_queue_position === 2);
    answer = { state: 'queued', queuePosition: 0 };
    await waitFor('the queue place to move', async () => (await job(id)).provider_queue_position === 0);
    answer = { state: 'running' };
    await waitFor('the queue place to clear', async () => (await job(id)).provider_queue_position === null);
    expect(await status(id)).toBe('running');
    // Finish it, so no later test's worker polls a job of this provider.
    answer = { state: 'failed', error: 'done', costUsd: 0, costSource: 'estimate' };
    await waitFor('the job to finish', async () => (await status(id)) === 'failed');
  });

  test('an HEVC output that cannot be converted is stored as it came, the job succeeds, and a warning tells the Admin', async () => {
    await mkdir(mockDir, { recursive: true });
    const hevcFile = join(mockDir, `${randomUUID()}-keep.mp4`);
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '1', '-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error', hevcFile]);
    const real = (await vi.importActual<typeof import('./media')>('./media')).ensureH264;
    vi.mocked(ensureH264).mockImplementationOnce((video, out, opts) => real(video, out, { ...opts, timeoutMs: 1 }));
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: pathToFileURL(hevcFile).href, costUsd: 0, costSource: 'estimate' }) })));
    const id = await newJob('u1');
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    const a = (await pool.query('select s3_key from assets where id = $1', [(await job(id)).output_asset_id])).rows[0];
    expect(Buffer.from(await getObject(a.s3_key)).equals(await readFile(hevcFile))).toBe(true);
    expect((await job(id)).error).toMatch(/^the clip was not converted to H\.264/);
  });

  test("a 480p row's output passes at its own 480p floor and still fails below it", async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
       values ('mock-480p', 'mock', 'mock', 'Mock 480p', '{9:16,1:1}', '{5,10}', 4, '480p', 0.05, '{}', true) on conflict do nothing`,
    );
    const clip = async (size: string) => {
      const file = join(mockDir, `${randomUUID()}-small.mp4`);
      await mkdir(mockDir, { recursive: true });
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      return pathToFileURL(file).href;
    };
    let output = await clip('480x854');
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: output, costUsd: 0, costSource: 'estimate' }) })));
    const draft = await newJob('u1', { model: 'mock-480p' });
    await send(draft, 'u1');
    await waitFor('the 480p job to succeed', async () => (await status(draft)) === 'succeeded');
    output = await clip('320x240');
    const tiny = await newJob('u2', { model: 'mock-480p' });
    await send(tiny, 'u2');
    await waitFor('the 240p job to fail', async () => (await status(tiny)) === 'failed');
    expect((await job(tiny)).error).toMatch(/320x240, below 480p/);
  });

  test('a 21:9 output keeps the 720p tier pixel area and passes the floor, while a thin one still fails', async () => {
    const clip = async (size: string) => {
      const file = join(mockDir, `${randomUUID()}-small.mp4`);
      await mkdir(mockDir, { recursive: true });
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      return pathToFileURL(file).href;
    };
    let output = await clip('1470x630'); // Seedance 21:9 at 720p
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: output, costUsd: 0, costSource: 'estimate' }) })));
    const wide = await newJob('u1');
    await send(wide, 'u1');
    await waitFor('the 21:9 job to succeed', async () => (await status(wide)) === 'succeeded');
    output = await clip('1470x540');
    const thin = await newJob('u2');
    await send(thin, 'u2');
    await waitFor('the thin job to fail', async () => (await status(thin)) === 'failed');
    expect((await job(thin)).error).toMatch(/1470x540, below 720p/);
  });

  test('sizes a provider rounds to a multiple of 16 still pass for 21:9, but a 480p clip returned for a 720p job fails', async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
       values ('mock-480p', 'mock', 'mock', 'Mock 480p', '{9:16,1:1}', '{5,10}', 4, '480p', 0.05, '{}', true) on conflict do nothing`,
    );
    const clip = async (size: string) => {
      const file = join(mockDir, `${randomUUID()}-small.mp4`);
      await mkdir(mockDir, { recursive: true });
      await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      return pathToFileURL(file).href;
    };
    let output = await clip('1456x624'); // 21:9 at 720p, rounded down to multiples of 16
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => ((await inner.status(pj)).state === 'running' ? { state: 'running' } : { state: 'succeeded', outputUrl: output, costUsd: 0, costSource: 'estimate' }) })));
    const rounded = await newJob('u1');
    await send(rounded, 'u1');
    await waitFor('the rounded 21:9 job to succeed', async () => (await status(rounded)) === 'succeeded');
    output = await clip('976x416'); // 21:9 at 480p, rounded down
    const small = await newJob('u2', { model: 'mock-480p' });
    await send(small, 'u2');
    await waitFor('the 480p 21:9 job to succeed', async () => (await status(small)) === 'succeeded');
    output = await clip('992x432'); // a 480p 21:9 clip for a 720p job
    const wrong = await newJob('u1');
    await send(wrong, 'u1');
    await waitFor('the 480p clip to fail on a 720p job', async () => (await status(wrong)) === 'failed');
    expect((await job(wrong)).error).toMatch(/992x432, below 720p/);
  });

  test('times out a job whose delivery keeps failing, frees its slot and settles it from timed_out', async () => {
    const id = await newJob('u2');
    const broken = counting(300, (inner) => ({ ...inner, status: async () => ({ state: 'succeeded', outputUrl: 'http://127.0.0.1:9/gone.mp4', costUsd: 0, costSource: 'estimate' }) }));
    await start(broken, { runTimeoutMs: 600, lateDeliveryMs: 0 });
    await send(id, 'u2');
    await waitFor('the job to time out', async () => (await status(id)) === 'timed_out');
    expect((await pool.query(`select count(*)::int as n from jobs where user_id = 'u2' and status in ('submitting', 'running')`)).rows[0].n).toBe(0);
    await waitFor('the late bill', async () => (await total(id)).is_final);
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true });
    expect((await job(id)).output_asset_id).toBeNull();
  });

  test('tries a late delivery only for lateDeliveryMs: the job goes back to timed_out each time it fails, then is billed without it', async () => {
    const id = await newJob('u2');
    const broken = counting(300, (inner) => ({ ...inner, status: async () => ({ state: 'succeeded', outputUrl: 'http://127.0.0.1:9/gone.mp4', costUsd: 0, costSource: 'estimate' }) }));
    await start(broken, { runTimeoutMs: 600, lateDeliveryMs: 1_500 });
    await send(id, 'u2');
    await waitFor('the late bill', async () => (await total(id)).is_final);
    const j = await job(id);
    expect([j.status, j.error, j.output_asset_id]).toEqual(['timed_out', 'timed out', null]);
    expect(Date.now() - j.finished_at.getTime()).toBeGreaterThan(1_400); // the failed deliveries kept the time-out's finished_at, so the window ran out
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'late_bill']);
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true });
  });

  test('a late delivery a crash left running is timed out again at its first time-out moment, so its window does not start over', async () => {
    const id = await newJob('u2');
    const givenUp = new Date(Date.now() - 60_000);
    await pool.query(`update jobs set status = 'running', provider_job_id = 'mock:0:ok:x', started_at = now() - interval '1 hour', finished_at = $2, claimed_by = 'gone' where id = $1`, [id, givenUp]);
    const broken = counting(300, (inner) => ({ ...inner, status: async () => ({ state: 'succeeded', outputUrl: 'http://127.0.0.1:9/gone.mp4', costUsd: 0, costSource: 'estimate' }) }));
    await start(broken, { runTimeoutMs: 600, lateDeliveryMs: 30_000 });
    await waitFor('the late bill', async () => (await total(id)).is_final);
    expect([await status(id), (await job(id)).finished_at]).toEqual(['timed_out', givenUp]);
  });

  test('times out a running job whose provider has no adapter', async () => {
    const id = await newJob('u2', { provider: 'fal' });
    await pool.query(`update jobs set status = 'running', provider_job_id = 'fal:1', started_at = now() - interval '1 hour', claimed_by = 'gone' where id = $1`, [id]);
    await start(counting(300), { runTimeoutMs: 60_000 });
    await waitFor('the job to time out', async () => (await status(id)) === 'timed_out');
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: false });
  });

  test('closes a job timed out over 24 h ago whose provider status keeps failing, keeping its estimate', async () => {
    const id = await newJob('u2');
    await pool.query(
      `update jobs set status = 'timed_out', error = 'timed out', provider_job_id = 'mock:0:ok:x', started_at = now() - interval '26 hours', finished_at = now() - interval '25 hours', claimed_by = 'gone' where id = $1`,
      [id],
    );
    await start(counting(300, (inner) => ({ ...inner, status: async () => { throw new Error('the key for this job was removed'); } })));
    await waitFor('the 24 h close', async () => (await total(id)).is_final);
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'actual_adjustment']);
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true });
  });
});

describe('Enhance', () => {
  /** The mock adapter, recording the prompts it was sent; the jobs are not flagged is_mock, which Enhance skips. */
  async function startWithEnhance(enhance: Enhancer) {
    const prompts: string[] = [];
    const inner = createMockProvider({ runMs: 200, dir: mockDir });
    const w = await startWorker({ pool, connectionString: testDb.url, providers: { mock: { ...inner, submit: (req) => (prompts.push(req.prompt), inner.submit(req)) } }, enhance, options: FAST });
    workers.push(w);
    return prompts;
  }
  const enhanced = async (id: string) => (await pool.query(`update jobs set enhance = true where id = $1`, [id]), id);

  test('sends the rewritten brief, cut to the model’s prompt limit, saves it with its cost and keeps the member’s prompt', async () => {
    const asked: [string, string, number][] = [];
    const prompts = await startWithEnhance(async (p, kind, max) => (asked.push([p, kind, max]), { prompt: `A detailed brief for ${p}.`, costUsd: 0.0004, provider: 'fal', model: 'google/gemini-2.5-flash' }));
    const id = await enhanced(await newJob('u1', { prompt: 'push in' }));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded'); // finished, so it holds no slot of the later tests
    expect(asked).toEqual([['push in', 'video', 2000]]); // the default limit of a model whose schema states none
    expect(prompts).toEqual(['A detailed brief for push in.']);
    const j = await job(id);
    expect([j.prompt, j.enhanced_prompt, Number(j.enhance_cost_usd)]).toEqual(['push in', 'A detailed brief for push in.', 0.0004]);
    // One llm row on the job, beside the provider rows; settling closed the provider run alone.
    const rows = await costs(id);
    expect(rows.filter((r) => r.kind === 'llm')).toEqual([{ kind: 'llm', usd: '0.0004', is_final: false }]);
    const provider = rows.filter((r) => r.kind !== 'llm').reduce((t, r) => t + Math.round(Number(r.usd) * 1e4), 0);
    expect(await total(id)).toEqual({ usd: ((provider + 4) / 1e4).toFixed(4), is_final: true });
  });

  test('books no llm row when Enhance reports no cost', async () => {
    await startWithEnhance(async (p) => ({ prompt: `Brief for ${p}.`, costUsd: null, provider: 'fal', model: 'm' }));
    const id = await enhanced(await newJob('u1', { prompt: 'tilt up' }));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect((await job(id)).enhanced_prompt).toBe('Brief for tilt up.');
    expect((await costs(id)).map((r) => r.kind)).not.toContain('llm');
  });

  test('falls back to the member’s prompt when the LLM fails, and never calls it with Enhance off', async () => {
    let calls = 0;
    const prompts = await startWithEnhance(async () => {
      calls++;
      throw new Error('rate limited');
    });
    const failed = await enhanced(await newJob('u2', { prompt: 'slow orbit' }));
    const off = await newJob('u3', { prompt: 'as written' });
    await send(failed, 'u2');
    await send(off, 'u3');
    await waitFor('both jobs to succeed', async () => (await Promise.all([failed, off].map(status))).every((s) => s === 'succeeded'));
    expect(prompts.sort()).toEqual(['as written', 'slow orbit']);
    expect(calls).toBe(1);
    expect((await job(failed)).enhanced_prompt).toBeNull();
    for (const id of [failed, off]) expect((await costs(id)).map((r) => r.kind)).not.toContain('llm');
  });

  test('with Enhance off a stored brief (a printed mockup’s scene prompt, copied by a retry) is not sent', async () => {
    const prompts = await startWithEnhance(async () => {
      throw new Error('never called');
    });
    const id = await newJob('u1', { prompt: 'kept as written' });
    await pool.query(`update jobs set enhanced_prompt = 'a scene with a green print area' where id = $1`, [id]);
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(prompts).toEqual(['kept as written']);
  });
});

describe('native audio', () => {
  test("a job's params.audio 'on' reaches the adapter with the endpoint's audio price; without it the job stays silent at the stored price", async () => {
    const requests: SubmitRequest[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) })));
    const loud = await newJob('u1');
    await pool.query(`update jobs set params = '{"format":"advanced","audio":"on"}' where id = $1`, [loud]);
    const quiet = await newJob('u2');
    await send(loud, 'u1');
    await send(quiet, 'u2');
    await waitFor('both submits', async () => requests.length === 2);
    const seen = requests.map((r) => [r.audio, r.model.usdPerSecond]).sort();
    expect(seen).toEqual([[false, 0.1], [true, 0]]); // the mock endpoint's audio price is 0 (AUDIO_USD_PER_SECOND)
    await waitFor('both jobs to finish', async () => (await status(loud)) === 'succeeded' && (await status(quiet)) === 'succeeded');
  });
});

describe('Create video extras', () => {
  test("a job's params.endAssetId and audioAssetIds reach the adapter as the end frame's and the clips' asset URLs; without them the request has none", async () => {
    const requests: SubmitRequest[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) })));
    const framed = await newJob('u1', { prompt: 'framed' });
    await pool.query(`update jobs set input_asset_ids = '{start}', params = '{"audio":"off","endAssetId":"last","audioAssetIds":"song,voice"}' where id = $1`, [framed]);
    const plain = await newJob('u2', { prompt: 'plain' });
    await send(framed, 'u1');
    await send(plain, 'u2');
    await waitFor('both submits', async () => requests.length === 2);
    const by = Object.fromEntries(requests.map((r) => [r.prompt, r]));
    expect(by.framed).toMatchObject({ imageUrls: ['asset://start'], endImageUrl: 'asset://last', audioUrls: ['asset://song', 'asset://voice'] });
    expect([by.plain!.endImageUrl, by.plain!.audioUrls]).toEqual([undefined, undefined]);
    await waitFor('both jobs to finish', async () => (await status(framed)) === 'succeeded' && (await status(plain)) === 'succeeded');
  });
});

/** Stores a real `seconds`-long clip as the input asset `id`, whose length at upload (duration_ms, read from the MP4 header) was `durationMs`. */
async function storeClip(id: string, seconds: number, durationMs: number): Promise<void> {
  const file = join(mockDir, `${randomUUID()}-ref.mp4`);
  await mkdir(mockDir, { recursive: true });
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  await putObject(`assets/${id}`, await readFile(file), 'video/mp4');
  await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, duration_ms, workspace_id) values ($1, 'u1', 'input', $2, 'r.mp4', 'video/mp4', 1, $3, 'ws_vet')`, [id, `assets/${id}`, durationMs]);
}

describe('Marketing Studio reference video', () => {
  test("a job's params.videoAssetId reaches the adapter as the one clip's asset URL; without it the request has none", async () => {
    await storeClip('motion', 3, 3000);
    const requests: SubmitRequest[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) })));
    const guided = await newJob('u1', { prompt: 'guided' });
    await pool.query(`update jobs set input_asset_ids = '{start}', params = '{"format":"advanced","audio":"off","videoAssetId":"motion"}' where id = $1`, [guided]);
    const plain = await newJob('u2', { prompt: 'plain' });
    await send(guided, 'u1');
    await send(plain, 'u2');
    await waitFor('both submits', async () => requests.length === 2);
    const by = Object.fromEntries(requests.map((r) => [r.prompt, r]));
    expect(by.guided!.videoUrls).toEqual(['asset://motion']);
    expect(by.plain!.videoUrls).toBeUndefined();
    await waitFor('both jobs to finish', async () => (await status(guided)) === 'succeeded' && (await status(plain)) === 'succeeded');
  });
});

describe('Motion Control orientation', () => {
  test("a job's params.orientation 'image' reaches the adapter; a job without it (every job made before the option) sends none, which fal's builder reads as video", async () => {
    const requests: SubmitRequest[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) })));
    const kept = await newJob('u1', { prompt: 'kept' });
    await pool.query(`update jobs set params = '{"orientation":"image"}' where id = $1`, [kept]);
    const old = await newJob('u2', { prompt: 'old' });
    await send(kept, 'u1');
    await send(old, 'u2');
    await waitFor('both submits', async () => requests.length === 2);
    const by = Object.fromEntries(requests.map((r) => [r.prompt, r]));
    expect(by.kept!.orientation).toBe('image');
    expect(by.old!.orientation).toBeUndefined();
    await waitFor('both jobs to finish', async () => (await status(kept)) === 'succeeded' && (await status(old)) === 'succeeded');
  });
});

describe('Hook effects padding', () => {
  test('a hook_effect job asks the adapter to pad its frames; any other job sends no pad', async () => {
    const requests: SubmitRequest[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) })));
    const hook = await newJob('u1', { prompt: 'hook' });
    await pool.query(`update jobs set feature = 'hook_effect' where id = $1`, [hook]);
    const plain = await newJob('u2', { prompt: 'plain' });
    await send(hook, 'u1');
    await send(plain, 'u2');
    await waitFor('both submits', async () => requests.length === 2);
    const by = Object.fromEntries(requests.map((r) => [r.prompt, r]));
    expect(by.hook!.pad).toBe(true);
    expect(by.plain!.pad).toBeUndefined();
    await waitFor('both jobs to finish', async () => (await status(hook)) === 'succeeded' && (await status(plain)) === 'succeeded');
  });
});

describe('Motion Control reference length', () => {
  /** A Motion Control job on a model that takes up to 30 s, whose reference plays `seconds` and whose header says the same. */
  async function motionJob(user: string, prompt: string, ref: string, seconds: number, orientation: string): Promise<string> {
    await storeClip(ref, seconds, seconds * 1000);
    const id = await newJob(user, { prompt, model: 'mock-motion' });
    await pool.query(`update jobs set feature = 'motion_control', input_asset_ids = $2, params = $3 where id = $1`, [id, ['start', ref], JSON.stringify({ orientation })]);
    return id;
  }

  test("a reference over 10 s is refused before submit on the image orientation, and sent on the video orientation; over the model's longest it is refused on both; the estimate is released", async () => {
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
       values ('mock-motion', 'mock', 'mock', 'Mock motion', '{9:16,1:1}', '{5,10,30}', 4, '720p', 0.1, '{}', true)`,
    );
    const prompts: string[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (prompts.push(req.prompt), inner.submit(req)) })));
    const image = await motionJob('u1', 'image-12', 'mref-12a', 12, 'image');
    const video = await motionJob('u2', 'video-12', 'mref-12b', 12, 'video');
    const tooLong = await motionJob('u1', 'video-35', 'mref-35', 35, 'video');
    await send(image, 'u1');
    await send(video, 'u2');
    await send(tooLong, 'u1');
    await waitFor('the three jobs to finish', async () => (await status(image)) === 'failed' && (await status(video)) === 'succeeded' && (await status(tooLong)) === 'failed');
    expect((await job(image)).error).toMatch(/^the reference video plays 12\.0 s, but this job takes at most 10 s/);
    expect((await job(tooLong)).error).toMatch(/^the reference video plays 35\.0 s, but this job takes at most 30 s/);
    expect(await total(image)).toEqual({ usd: '0.0000', is_final: true });
    expect(await total(tooLong)).toEqual({ usd: '0.0000', is_final: true });
    expect(prompts).toEqual(['video-12']);
  });
});

describe('Video edit', () => {
  test("its clip goes as the job's one input, its own words are rewritten as an edit instruction, and a clip that plays past its stored length is refused before submit", async () => {
    const asked: string[] = [];
    const requests: SubmitRequest[] = [];
    const provider = counting(300, (inner) => ({ ...inner, submit: async (req) => (requests.push(req), inner.submit(req)) }));
    workers.push(await startWorker({ pool, connectionString: testDb.url, providers: { mock: provider }, enhance: async (p, kind) => (asked.push(kind), { prompt: `Edit [Video1]: ${p}`, costUsd: null, provider: 'fal', model: 'm' }), options: FAST }));
    await storeClip('edit-ok', 4, 4000);
    await storeClip('edit-long', 8, 4000); // its header says 4 s
    const ok = await newJob('u1', { prompt: 'đổi áo sang màu đỏ' });
    const long = await newJob('u2', { prompt: 'edit-long' });
    await pool.query(`update jobs set feature = 'video_edit', enhance = true, input_asset_ids = '{edit-ok}' where id = $1`, [ok]);
    await pool.query(`update jobs set feature = 'video_edit', input_asset_ids = '{edit-long}' where id = $1`, [long]);
    await send(ok, 'u1');
    await send(long, 'u2');
    await waitFor('both jobs to finish', async () => (await status(ok)) === 'succeeded' && (await status(long)) === 'failed');
    expect(asked).toEqual(['edit']);
    expect(requests.map((r) => [r.prompt, r.imageUrls])).toEqual([['Edit [Video1]: đổi áo sang màu đỏ', ['asset://edit-ok']]]);
    expect((await job(long)).error).toMatch(/^the reference video plays 8\.0 s, but its file header says 4\.0 s/);
    expect(await total(long)).toEqual({ usd: '0.0000', is_final: true });
  });
});

describe('Marketing Studio reference video price', () => {
  test('the submit and the status that settles the job both see the rate that includes the clip: $0.1857 x (5 s out + 5 s reference) / 5 s on Seedance 2.0 Reference', async () => {
    const rates: [string, number][] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (rates.push(['submit', req.model.usdPerSecond]), inner.submit(req)), status: async (job) => (rates.push(['status', job.model.usdPerSecond]), inner.status(job)) })));
    await pool.query(
      `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
       values ('mock-seedance-ref', 'mock', 'bytedance/seedance-2.0/us/reference-to-video', 'Mock Seedance', '{9:16}', '{5}', 4, '720p', 0.3024, '{}', true)`,
    );
    await storeClip('ref-clip', 4.2, 4200);
    const guided = await newJob('u1', { prompt: 'priced', model: 'mock-seedance-ref' });
    await pool.query(`update jobs set input_asset_ids = '{start}', params = '{"format":"advanced","audio":"off","videoAssetId":"ref-clip"}' where id = $1`, [guided]);
    await send(guided, 'u1');
    await waitFor('the job to finish', async () => (await status(guided)) === 'succeeded');
    expect(rates.length).toBeGreaterThanOrEqual(2);
    for (const [, rate] of rates) expect(rate).toBeCloseTo((0.1857 * (5 + 5)) / 5, 6); // 4.2 s counts as 5
    expect(new Set(rates.map(([at]) => at))).toEqual(new Set(['submit', 'status']));
  });

  test('a reference video that plays more than 1 s longer than its header said is refused before submit, and its estimate released (#349)', async () => {
    const prompts: string[] = [];
    await start(counting(300, (inner) => ({ ...inner, submit: async (req) => (prompts.push(req.prompt), inner.submit(req)) })));
    await storeClip('ref-short-header', 6, 2000); // a 6 s clip whose header claims 2 s
    await storeClip('ref-close', 3, 2500); // within 1 s of its header: still sent
    const lying = await newJob('u1', { prompt: 'lying' });
    const close = await newJob('u2', { prompt: 'close' });
    await pool.query(`update jobs set input_asset_ids = '{start}', params = '{"format":"advanced","audio":"off","videoAssetId":"ref-short-header"}' where id = $1`, [lying]);
    await pool.query(`update jobs set input_asset_ids = '{start}', params = '{"format":"advanced","audio":"off","videoAssetId":"ref-close"}' where id = $1`, [close]);
    await send(lying, 'u1');
    await send(close, 'u2');
    await waitFor('the lying job to fail and the close one to succeed', async () => (await status(lying)) === 'failed' && (await status(close)) === 'succeeded');
    expect((await job(lying)).error).toMatch(/^the reference video plays 6\.0 s, but its file header says 2\.0 s/);
    expect(await total(lying)).toEqual({ usd: '0.0000', is_final: true });
    expect(prompts).toEqual(['close']);
  });
});

describe('Marketing Studio end text', () => {
  test("burns params.endText into the delivered clip; when the overlay fails, the provider's clip is kept and the job says why", async () => {
    // A clip with PCM sound (in Matroska), which cannot be copied into an MP4, so the overlay fails after the provider has billed.
    const odd = join(mockDir, `${randomUUID()}-pcm.mp4`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-f', 'lavfi', '-i', 'sine', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-f', 'matroska', odd]);
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => {
      const s = await inner.status(pj);
      return s.state === 'succeeded' && (await pool.query(`select 1 from jobs where provider_job_id = $1 and prompt = 'odd'`, [pj.providerJobId])).rowCount ? { ...s, outputUrl: pathToFileURL(odd).href } : s;
    } })));
    const marked = await newJob('u1', { prompt: 'marked' });
    const odds = await newJob('u2', { prompt: 'odd' });
    for (const id of [marked, odds]) await pool.query(`update jobs set feature = 'marketing', params = '{"endText":"Mua ngay hôm nay!","endTextPos":"top"}' where id = $1`, [id]);
    await send(marked, 'u1');
    await send(odds, 'u2');
    await waitFor('both jobs to succeed', async () => (await status(marked)) === 'succeeded' && (await status(odds)) === 'succeeded');
    const m = await job(marked);
    expect(m.error).toBeNull();
    // The stored clip is the re-encoded one, not the mock's own file.
    const stored = (await pool.query('select bytes from assets where id = $1', [m.output_asset_id])).rows[0].bytes;
    expect(stored).not.toBe((await stat(join(mockDir, `${m.provider_job_id.split(':')[3]}.mp4`))).size);
    const kept = await job(odds);
    expect(kept.error).toMatch(/^the end text was not added: /);
    const asset = (await pool.query('select width, height, bytes from assets where id = $1', [kept.output_asset_id])).rows[0];
    expect(asset).toEqual({ width: 720, height: 1280, bytes: (await stat(odd)).size }); // the provider's clip as it came
  });
});

describe("a clip whose length the member's own video set", () => {
  test('is billed for the length that came back when it is longer than the job asked, and other clips keep their estimate', async () => {
    const long = join(mockDir, `${randomUUID()}-long.mp4`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '9', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', long]);
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => {
      const s = await inner.status(pj);
      return s.state === 'succeeded' ? { ...s, outputUrl: pathToFileURL(long).href, costUsd: 0.84 } : s;
    } })));
    const motion = await newJob('u1', { prompt: 'motion', estimate: '0.8400' });
    const plain = await newJob('u2', { prompt: 'plain', estimate: '0.8400' });
    await storeClip('motion-ref', 5, 5000);
    await pool.query(`update jobs set feature = 'motion_control', input_asset_ids = '{start,motion-ref}' where id = $1`, [motion]);
    await send(motion, 'u1');
    await send(plain, 'u2');
    await waitFor('both jobs to succeed', async () => (await status(motion)) === 'succeeded' && (await status(plain)) === 'succeeded');
    expect(Number((await total(motion)).usd)).toBeCloseTo((0.84 * 9) / 5, 4); // a 5 s job whose clip came back 9 s long
    expect(Number((await total(plain)).usd)).toBeCloseTo(0.84, 4);
    // Every video output records the length that came back, whatever the feature.
    for (const id of [motion, plain]) expect((await pool.query('select duration_ms from assets where id = $1', [(await job(id)).output_asset_id])).rows[0].duration_ms).toBeCloseTo(9000, -2);
  });

  test('keeps its estimate when it is shorter than the job asked (settle never books less), and still records the length that came back', async () => {
    const short = join(mockDir, `${randomUUID()}-short.mp4`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '3.7', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', short]);
    await start(counting(300, (inner) => ({ ...inner, status: async (pj) => {
      const s = await inner.status(pj);
      return s.state === 'succeeded' ? { ...s, outputUrl: pathToFileURL(short).href, costUsd: 0.756 } : s;
    } })));
    const motion = await newJob('u1', { prompt: 'motion-short', estimate: '0.7560' });
    const plain = await newJob('u2', { prompt: 'plain-short', estimate: '0.7560' });
    await storeClip('motion-ref-short', 6, 6000);
    await pool.query(`update jobs set feature = 'motion_control', duration_s = 6, input_asset_ids = '{start,motion-ref-short}' where id = $1`, [motion]);
    await pool.query(`update jobs set duration_s = 6 where id = $1`, [plain]);
    await send(motion, 'u1');
    await send(plain, 'u2');
    await waitFor('both jobs to succeed', async () => (await status(motion)) === 'succeeded' && (await status(plain)) === 'succeeded');
    expect(Number((await total(motion)).usd)).toBeCloseTo(0.756, 4); // a 6 s job whose clip plays 3.7 s
    expect(Number((await total(plain)).usd)).toBeCloseTo(0.756, 4);
    expect((await pool.query('select duration_ms from assets where id = $1', [(await job(motion)).output_asset_id])).rows[0].duration_ms).toBeCloseTo(3700, -2);
  });
});

describe('a submit that pg-boss expiry or an error would orphan', () => {
  test('is not aborted by the pg-boss expiry of the handler', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    // The provider takes 3 s to accept the job; pg-boss expires the handler after 1 s.
    const slow = counting(300, (inner) => ({ ...inner, submit: async (req) => { await new Promise((r) => setTimeout(r, 3_000)); return inner.submit(req); } }));
    await start(slow);
    await boss.send(VIDEO_QUEUE, { jobId: id }, { ...videoSendOptions('u1', id), expireInSeconds: 1 });
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
    expect((await job(id)).provider_job_id).toMatch(/^mock:/);
  });

  test('turns a submitting row of this worker that no submit holds into failed_unknown, keeping the estimate', async () => {
    const id = await newJob('u3', { estimate: '2.5000' });
    const w = await start(counting(300));
    await pool.query(`update jobs set status = 'submitting', claimed_by = $2 where id = $1`, [id, w.id]);
    await waitFor('failed_unknown', async () => {
      await w.reconcile();
      return (await status(id)) === 'failed_unknown';
    });
    expect(await total(id)).toEqual({ usd: '2.5000', is_final: false });
  });

  test('does not mark a job admitted while the lost-submit check is waiting for its turn', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    // The lost-submit UPDATE is held back, as when the pool is busy; the job is admitted in the meantime.
    let reached!: () => void;
    let open!: () => void;
    const hit = new Promise<void>((r) => { reached = r; });
    const opened = new Promise<void>((r) => { open = r; });
    const hold = async (sql: unknown) => {
      if (typeof sql === 'string' && sql.includes('the worker stopped while submitting')) {
        reached();
        await opened;
      }
    };
    const bind = (t: object, p: string | symbol) => {
      const v = Reflect.get(t, p, t);
      return typeof v === 'function' ? v.bind(t) : v;
    };
    const slowPool = new Proxy(pool, {
      get(t, p) {
        if (p === 'query') return async (sql: unknown, ...a: unknown[]) => { await hold(sql); return (t.query as (...x: unknown[]) => unknown)(sql, ...a); };
        if (p === 'connect') {
          return async () => {
            const c = await t.connect();
            return new Proxy(c, { get: (ct, cp) => (cp === 'query' ? async (sql: unknown, ...a: unknown[]) => { await hold(sql); return (ct.query as (...x: unknown[]) => unknown)(sql, ...a); } : bind(ct, cp)) });
          };
        }
        return bind(t, p);
      },
    });
    const slowSubmit = counting(300, (inner) => ({ ...inner, submit: async (req) => { await new Promise((r) => setTimeout(r, 2_000)); return inner.submit(req); } }));
    workers.push(await startWorker({ pool: slowPool, connectionString: testDb.url, providers: { mock: slowSubmit }, options: FAST }));
    await hit;
    await send(id, 'u1');
    await new Promise((r) => setTimeout(r, 700));
    open();
    const seen = new Set<string>();
    await waitFor('the job to succeed', async () => {
      seen.add(await status(id));
      return seen.has('succeeded');
    });
    expect(seen).not.toContain('failed_unknown');
    expect(counting.submits).toBe(1);
  });

  test('saves the provider job id even when the row was already marked failed_unknown, so its late result is still delivered', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // The result is ready 1.5 s after the submit, well after the id is saved, so the row still reads failed_unknown when checked below.
    const held = counting(1_500, (inner) => ({ ...inner, submit: async (req) => { const out = await inner.submit(req); await gate; return out; } }));
    await start(held);
    await send(id, 'u1');
    await waitFor('the submit', async () => counting.submits === 1 && (await status(id)) === 'submitting');
    await pool.query(`update jobs set status = 'failed_unknown', error = 'lost', finished_at = now() where id = $1`, [id]);
    release();
    await waitFor('the provider job id', async () => (await job(id)).provider_job_id);
    expect(await status(id)).toBe('failed_unknown');
    await waitFor('the late result', async () => (await total(id)).is_final);
    const j = await job(id);
    expect([j.status, j.error]).toEqual(['succeeded', null]);
    expect(j.output_asset_id).not.toBeNull();
    expect(await total(id)).toEqual({ usd: '1.5000', is_final: true });
  });

  test('a submit the provider refuses with a 4xx fails, releases its estimate and leaves the daily clip count, where a 408 or 429 keeps both', async () => {
    await pool.query(`insert into users (id, email, name) values ('u4', 'u4@example.test', 'u4')`);
    // The prompt names the HTTP status the provider answers.
    const refusing = counting(300, (inner) => ({
      ...inner,
      submit: async (req) => {
        throw new ProviderHttpError(Number(req.prompt), '{"detail":"refused"}', `fal submit: HTTP ${req.prompt} {"detail":"refused"}`);
      },
    }));
    const [refused, timedOut, throttled] = [await newJob('u4', { prompt: '422' }), await newJob('u4', { prompt: '408' }), await newJob('u4', { prompt: '429' })];
    expect((await dailyClips(pool, 'u4')).today).toBe(3);
    await start(refusing);
    for (const id of [refused, timedOut, throttled]) await send(id, 'u4');
    const ended = async (id: string) => !['queued', 'submitting', 'running'].includes(await status(id));
    await waitFor('every submit to end', async () => (await ended(refused)) && (await ended(timedOut)) && (await ended(throttled)));
    expect([await status(refused), await status(timedOut), await status(throttled)]).toEqual(['failed', 'failed_unknown', 'failed_unknown']);
    expect((await job(refused)).error).toMatch(/HTTP 422/);
    expect(await total(refused)).toEqual({ usd: '0.0000', is_final: true });
    expect([(await total(timedOut)).is_final, (await total(throttled)).is_final]).toEqual([false, false]);
    expect((await dailyClips(pool, 'u4')).today).toBe(2);
  });

  test('a database error while saving the provider job id is tried again through the retry window, so the job runs with its id; past it the job ends failed_unknown with every attempt logged', async () => {
    counting.submits = 0;
    const [kept, lost] = [await newJob('u1'), await newJob('u1')];
    // The save of the id fails as while Postgres restarts: for `kept` on every attempt but the last, for `lost` on every one.
    const failing = new Map([[kept, FAST.saveIdRetryMs!.length], [lost, Infinity]]);
    const saves = new Map<string, number>();
    const flaky = new Proxy(pool, {
      get(t, p) {
        if (p === 'query') {
          return async (sql: unknown, ...a: unknown[]) => {
            const jobId = (a[0] as string[] | undefined)?.[0] ?? '';
            if (typeof sql === 'string' && sql.includes('set provider_job_id')) {
              saves.set(jobId, (saves.get(jobId) ?? 0) + 1);
              if (saves.get(jobId)! <= (failing.get(jobId) ?? 0)) throw new Error('Connection terminated unexpectedly');
            }
            return (t.query as (...x: unknown[]) => unknown)(sql, ...a);
          };
        }
        const v = Reflect.get(t, p, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const errors = vi.spyOn(console, 'error');
    let held = true;
    const holding = counting(300, (inner) => ({ ...inner, status: async (j) => (held ? { state: 'running' } : inner.status(j)) }));
    workers.push(await startWorker({ pool: flaky, connectionString: testDb.url, providers: { mock: holding }, options: FAST }));
    await send(kept, 'u1');
    await send(lost, 'u1');
    await waitFor('both saves to end', async () => ((await job(kept)).provider_job_id || (await status(kept)) === 'failed_unknown') && (await status(lost)) === 'failed_unknown');
    const [k, l] = [await job(kept), await job(lost)];
    const attempts = FAST.saveIdRetryMs!.length + 1;
    expect([k.status, k.provider_job_id, saves.get(kept)]).toEqual(['running', expect.stringMatching(/^mock:/), attempts]);
    expect([l.status, l.provider_job_id, saves.get(lost)]).toEqual(['failed_unknown', null, attempts]);
    const logged = errors.mock.calls.map((c) => String(c[0])).filter((m) => m.includes(`of job ${lost}, attempt`));
    expect(logged).toHaveLength(attempts);
    expect(logged.at(-1)).toMatch(new RegExp(`saving provider job id mock:\\S+ of job ${lost}, attempt ${attempts}; giving up`));
    errors.mockRestore();
    held = false;
    await waitFor('the kept job to succeed', async () => (await status(kept)) === 'succeeded');
    expect(counting.submits).toBe(2);
  });
});

describe('admission', () => {
  test('keeps at most 2 jobs per user and 3 in all running, even when pg-boss would let more through', async () => {
    const users = ['u1', 'u1', 'u1', 'u2', 'u2'];
    const ids = await Promise.all(users.map((u) => newJob(u)));
    await start(counting(1_200), { perUserLimit: 2, globalLimit: 3 });
    // Each job goes in its own pg-boss group, so only the table check limits them.
    await Promise.all(ids.map((id, i) => send(id, users[i]!, id)));

    let maxUser = 0;
    let maxAll = 0;
    await waitFor('every job to succeed', async () => {
      const { rows } = await pool.query(`select user_id, count(*)::int as n from jobs where status in ('submitting', 'running') group by user_id`);
      maxUser = Math.max(maxUser, ...rows.map((r) => r.n));
      maxAll = Math.max(maxAll, rows.reduce((s, r) => s + r.n, 0));
      const done = await pool.query(`select count(*)::int as n from jobs where id = any($1::text[]) and status = 'succeeded'`, [ids]);
      return done.rows[0].n === ids.length;
    });
    expect(maxUser).toBe(2);
    expect(maxAll).toBe(3);
  });
});

describe('restarts', () => {
  test('a new worker resumes a running job and finishes it, without submitting again', async () => {
    counting.submits = 0;
    const id = await newJob('u2');
    const provider = counting(2_000);
    const first = await start(provider);
    await send(id, 'u2');
    await waitFor('the job to run', async () => (await status(id)) === 'running');
    await first.stop();
    expect(await status(id)).toBe('running');

    await start(provider);
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
    expect((await job(id)).output_asset_id).not.toBeNull();
  });

  test('a crash between submit and saving the id ends as failed_unknown and keeps the estimate', async () => {
    counting.submits = 0;
    const id = await newJob('u3', { estimate: '2.5000' });
    // The provider takes the job, but the process dies before it can save the id.
    const lost = counting(500, (inner) => ({ ...inner, submit: async (req) => { await inner.submit(req); return new Promise<never>(() => undefined); } }));
    const first = await start(lost);
    await send(id, 'u3');
    await waitFor('the submit', async () => counting.submits === 1 && (await status(id)) === 'submitting');
    await first.stop();
    expect((await job(id)).claimed_by).toBe(first.id);
    expect(await status(id)).toBe('submitting');

    await start(counting(500), { heartbeatStaleMs: 600 });
    await waitFor('failed_unknown', async () => (await status(id)) === 'failed_unknown');
    expect(counting.submits).toBe(1); // the second worker never submits it again
    expect(await total(id)).toEqual({ usd: '2.5000', is_final: false });
  });

  test('stop() lets a submit in flight finish and save its id, so the next worker delivers the job instead of losing it', async () => {
    counting.submits = 0;
    const id = await newJob('u3');
    const slow = counting(300, (inner) => ({ ...inner, submit: async (req) => { const out = await inner.submit(req); await new Promise((r) => setTimeout(r, 800)); return out; } }));
    const first = await start(slow, { drainMs: 10_000 });
    await send(id, 'u3');
    await waitFor('the submit', async () => counting.submits === 1 && (await status(id)) === 'submitting');
    await first.stop();
    const j = await job(id);
    expect([j.status, j.provider_job_id]).toEqual(['running', expect.stringMatching(/^mock:/)]);

    await start(counting(300));
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
  });

  test('a job claimed after stop() began is not submitted: it goes back to queued, and the next worker runs it once', async () => {
    counting.submits = 0;
    const first = await start(counting(300), { reconcileEveryMs: 60_000, drainMs: 10_000 });
    await first.reconcile(); // the start-up pass, so the only session waiting for the admission lock below is this job's admission
    const id = await newJob('u1'); // after that pass, which would have sent it a second time
    const lock = await pool.connect();
    let stopped!: Promise<void>;
    try {
      await lock.query('begin');
      await lock.query(`select pg_advisory_xact_lock(hashtext('video-admission'))`);
      await send(id, 'u1');
      const waiting = async () => (await pool.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%video-admission%'`)).rows[0].n;
      await waitFor('the admission to wait for the lock', async () => (await waiting()) === 1);
      stopped = first.stop();
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      await lock.query('commit');
      lock.release();
    }
    await stopped;
    expect([await status(id), (await job(id)).claimed_by, counting.submits]).toEqual(['queued', null, 0]);

    await start(counting(300));
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
  });

  test('re-sends a queued job whose pg-boss job was deleted, and runs it exactly once', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    const pgbossId = await send(id, 'u1');
    await boss.deleteJob(VIDEO_QUEUE, pgbossId!);
    await start(counting(300));
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'actual_adjustment']);
  });

  test('re-sends a queued job whose pg-boss job died with its worker before submitting, and runs it exactly once', async () => {
    counting.submits = 0;
    const id = await newJob('u2');
    await send(id, 'u2');
    // A worker took the pg-boss job and died holding it; pg-boss later fails it (expiry).
    const [held] = await boss.fetch(VIDEO_QUEUE);
    expect(held?.data).toEqual({ jobId: id });
    await boss.fail(VIDEO_QUEUE, held!.id);
    expect(await status(id)).toBe('queued');

    await start(counting(300));
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(counting.submits).toBe(1);
  });

  test('never submits a job its member canceled while it was queued, though its pg-boss job is still waiting', async () => {
    counting.submits = 0;
    const id = await newJob('u1');
    await send(id, 'u1');
    expect(await cancelQueued(pool, id, 'u1', 'ws_vet')).toBe('canceled');
    await start(counting(300));
    await new Promise((r) => setTimeout(r, 1_500)); // the claim is `update ... where status = 'queued'`, so the canceled row is gone for it
    expect(counting.submits).toBe(0);
    expect((await job(id)).status).toBe('failed');
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'release']);
    expect((await total(id)).usd).toBe('0.0000');
  });

  test('runs a job once even when pg-boss holds two jobs for it', async () => {
    counting.submits = 0;
    const id = await newJob('u3');
    await send(id, 'u3');
    await send(id, 'u3');
    await start(counting(300));
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    await new Promise((r) => setTimeout(r, 1_000));
    expect(counting.submits).toBe(1);
    expect((await costs(id)).map((c) => c.kind)).toEqual(['estimate', 'actual_adjustment']);
  });
});

describe('image jobs', () => {
  /** A queued image job with its estimate booked; the estimate is the price of its resolution unless given. */
  async function newImageJob(userId: string, o: { prompt?: string; ratio?: string; resolution?: string; isMock?: boolean; quality?: string; thinking?: string; view?: string; estimate?: string } = {}): Promise<string> {
    const id = randomUUID();
    const resolution = o.resolution ?? '1K';
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, is_mock, workspace_id)
       values ($1, $2, 'team-unassigned', 'image', 'mock-image', 'mock', $3, $4, 0, $5, '{}', $6, 'ws_vet')`,
      [id, userId, o.prompt ?? 'a product', o.ratio ?? '3:4', JSON.stringify({ resolution, ...(o.quality && { quality: o.quality }), ...(o.thinking && { thinking: o.thinking }), ...(o.view && { view: o.view }) }), o.isMock ?? false],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, o.estimate ?? (resolution === '2K' ? '0.3000' : '0.1500')));
    return id;
  }

  async function startImages(image: ImageProvider, options: Partial<WorkerOptions> = {}): Promise<RunningWorker> {
    const w = await startWorker({ pool, connectionString: testDb.url, providers: { mock: counting(300) }, imageProviders: { mock: image }, options: { ...FAST, ...options } });
    workers.push(w);
    return w;
  }

  /** The mock image provider, recording what it was asked and, like the fal adapter, reporting the model price as the cost. */
  function recording(requests: ImageSubmitRequest[], output?: (inner: string) => Promise<string>): ImageProvider {
    const inner = createMockImageProvider({ runMs: 300, dir: mockDir });
    return {
      ...inner,
      async submit(req) {
        requests.push(req);
        return inner.submit(req);
      },
      async status(job) {
        const st = await inner.status(job);
        if (st.state !== 'succeeded') return st;
        return { ...st, outputUrl: output ? await output(st.outputUrl) : st.outputUrl, costUsd: Number(job.model.imagePrices[job.resolution]) };
      },
    };
  }

  test('runs a mock image job: a PNG output in MinIO, a JPEG preview of the same size as its poster, nothing billed', async () => {
    const id = await newImageJob('u1', { isMock: true, ratio: '3:4' });
    await startImages(createMockImageProvider({ runMs: 300, dir: mockDir }));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');

    const j = await job(id);
    const a = (await pool.query(`select kind, mime, filename, bytes, width, height, s3_key, owner_id from assets where id = $1`, [j.output_asset_id])).rows[0];
    expect(a).toMatchObject({ kind: 'output', mime: 'image/png', owner_id: 'u1', width: 192, height: 256 });
    expect(a.filename).toBe(`image-${id.slice(0, 8)}.png`);
    const head = await s3().send(new HeadObjectCommand({ Bucket: bucketName(), Key: a.s3_key }));
    expect([head.ContentLength, head.ContentType]).toEqual([a.bytes, 'image/png']);
    const p = (await pool.query(`select kind, mime, filename, width, height, owner_id from assets where id = $1`, [j.poster_asset_id])).rows[0];
    expect(p).toEqual({ kind: 'output', mime: 'image/jpeg', filename: `preview-${id.slice(0, 8)}.jpg`, width: 192, height: 256, owner_id: 'u1' }); // never enlarged
    expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.0000'], ['actual_adjustment', '0.0000']]);
  });

  test('a Vertex image whose first delivery fails is delivered on the next pass, and Vertex forgets it only then', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const answer = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] };
    // The real Vertex adapter over a canned Google answer (nothing leaves the machine), keeping its outcome in MinIO as the worker's does.
    const vertex = createVertexImageProvider({ key: { client_email: 'sa@test.invalid', private_key: 'unused' }, project: 'proj', fetch: async () => Response.json(answer), token: async () => 'tok', store: { put: putObject, get: getObject, delete: deleteObject } });
    let reads = 0;
    const flaky: ImageProvider = {
      ...vertex,
      // The mock model has no Vertex request, so the call is made as Nano Banana Pro.
      submit: (req) => vertex.submit({ ...req, model: { ...req.model, endpoint: 'gemini-3-pro-image' } }),
      async status(job) {
        const s = await vertex.status(job);
        // The first delivery cannot fetch the image, as when MinIO or the network fails for a moment.
        return s.state === 'succeeded' && ++reads === 1 ? { ...s, outputUrl: 'http://127.0.0.1:9/gone.png' } : s;
      },
    };
    const id = await newImageJob('u1');
    await startImages(flaky);
    await send(id, 'u1');
    await waitFor('the job to close', async () => !['queued', 'submitting', 'running'].includes(await status(id)));
    expect([await status(id), reads]).toEqual(['succeeded', 2]);
    expect((await job(id)).output_asset_id).not.toBeNull();
    await waitFor('the stored outcome to be removed', async () => !(await hasObject(`vertex-outcomes/${(await job(id)).provider_job_id}.json`)));
  });

  describe("a running job the model's server failed (fal's 5xx result)", () => {
    const down: ProviderStatus = { state: 'failed', error: 'fal result: HTTP 504 {"detail":[{"type":"downstream_service_unavailable"}]}', costUsd: 0, costSource: 'estimate', serverError: true };
    const failing = (failures: number) => {
      let left = failures;
      return counting(300, (inner) => ({ ...inner, status: async (j) => (left-- > 0 ? down : inner.status(j)) }));
    };

    test('is sent again at once and succeeds, billed once', async () => {
      const before = counting.submits;
      await start(failing(1), { resendAfterMs: 500 });
      const id = await newJob('u3', { estimate: '0.3475' });
      await send(id, 'u3');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      expect(counting.submits - before).toBe(2);
      expect((await costs(id)).filter((c) => c.kind !== 'actual_adjustment').map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.3475']]);
    });

    test('past requeue5xxMs after it was created, it fails unbilled', async () => {
      await start(failing(99));
      const id = await newJob('u3', { estimate: '0.3475' });
      await pool.query(`update jobs set created_at = now() - interval '4 minutes' where id = $1`, [id]);
      await send(id, 'u3');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      expect((await job(id)).error).toBe(down.error);
      expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
    });
  });

  describe('a running job the provider ends for quota (a Vertex Omni interaction with RESOURCE_EXHAUSTED)', () => {
    const quota: ProviderStatus = { state: 'failed', error: 'Vertex Omni interaction failed: Resource exhausted. Please try again later.', costUsd: 0, costSource: 'estimate', rateLimited: true };
    /** The mock provider whose first `refusals` status reads end the job for quota. */
    const refusing = (refusals: number) => {
      let left = refusals;
      return counting(300, (inner) => ({ ...inner, status: async (j) => (left-- > 0 ? quota : inner.status(j)) }));
    };

    test('goes back to queued with its one estimate, is sent again and succeeds, billed once', async () => {
      const errors = vi.spyOn(console, 'error');
      const before = counting.submits;
      await start(refusing(1), { resendAfterMs: 500 });
      const id = await newJob('u3', { estimate: '0.3475' });
      await send(id, 'u3');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      const requeues = errors.mock.calls.filter((c) => String(c[0]).includes(`vertex 429 on ${id}, queued again`)).length;
      errors.mockRestore();
      expect([requeues, counting.submits - before]).toEqual([1, 2]);
      expect((await costs(id)).filter((c) => c.kind !== 'actual_adjustment').map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.3475']]);
      expect((await total(id)).is_final).toBe(true);
    });

    test('past requeue429Ms after it was created, it fails unbilled with the quota error', async () => {
      await start(refusing(99));
      const id = await newJob('u3', { estimate: '0.3475' });
      await pool.query(`update jobs set created_at = now() - interval '16 minutes' where id = $1`, [id]);
      await send(id, 'u3');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      expect((await job(id)).error).toMatch(/Resource exhausted/);
      expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
    });

    test('a failure that is not a quota refusal still fails at once, keeping what the provider billed', async () => {
      const before = counting.submits;
      await start(counting(300, (inner) => ({ ...inner, status: async () => ({ ...quota, error: 'Vertex Omni interaction failed: blocked', costUsd: 0.3475, rateLimited: undefined }) })));
      const id = await newJob('u3', { estimate: '0.3475' });
      await send(id, 'u3');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      expect(counting.submits - before).toBe(1);
      expect(await total(id)).toEqual({ usd: '0.3475', is_final: true });
    });
  });

  describe('a Vertex image call Google still refuses with 429 after the adapter retries', () => {
    const refused = () => Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    const pictured = async () => {
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
      const answer = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] };
      return () => Response.json(answer);
    };
    beforeAll(async () => {
      await pool.query(`insert into users (id, email, name) values ('u5', 'u5@example.test', 'u5')`);
    });

    /** The real Vertex adapter over canned Google answers (the last one repeats; nothing leaves the machine), its retry waits skipped, as provider vertex beside `others`. */
    async function startVertex(answers: (() => Response)[], options: Partial<WorkerOptions> = {}, others: Partial<Record<string, ImageProvider>> = {}, db = pool) {
      const calls = { n: 0 };
      const fetch = async () => answers[Math.min(calls.n++, answers.length - 1)]!();
      const vertex = createVertexImageProvider({ key: { client_email: 'sa@test.invalid', private_key: 'unused' }, project: 'proj', fetch, token: async () => 'tok', sleep: async () => undefined });
      // The mock model has no Vertex request, so the call is made as Nano Banana Pro.
      const image: ImageProvider = { ...vertex, submit: (req) => vertex.submit({ ...req, model: { ...req.model, endpoint: 'gemini-3-pro-image' } }) };
      workers.push(await startWorker({ pool: db, connectionString: testDb.url, providers: { mock: counting(300) }, imageProviders: { vertex: image, ...others }, options: { ...FAST, ...options } }));
      return calls;
    }
    const vertexJob = async (estimate?: string) => {
      const id = await newImageJob('u5', { estimate });
      await pool.query(`update jobs set provider = 'vertex' where id = $1`, [id]);
      return id;
    };

    test('the job goes back to queued with its one estimate, is sent again and succeeds, billed once', async () => {
      const calls = await startVertex([refused, refused, refused, refused, await pictured()], { resendAfterMs: 2_000 });
      const id = await vertexJob();
      await send(id, 'u5');
      await waitFor('the job to be queued again', async () => calls.n === 4 && (await status(id)) === 'queued');
      expect((await job(id)).claimed_by).toBeNull();
      expect(await total(id)).toEqual({ usd: '0.1500', is_final: false });
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      expect(calls.n).toBe(5);
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['actual_adjustment', '0.0000']]);
    });

    test('a round that ends more than requeue429Ms (15 min) after the job was created fails it unbilled with the 429, as before', async () => {
      const calls = await startVertex([refused]);
      const id = await vertexJob();
      await pool.query(`update jobs set created_at = now() - interval '16 minutes' where id = $1`, [id]);
      await send(id, 'u5');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      expect((await job(id)).error).toMatch(/^vertex: HTTP 429 .*RESOURCE_EXHAUSTED/);
      expect(calls.n).toBe(4);
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['release', '-0.1500']]);
      expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
    });

    test('under 429s that never end, the job is queued again round after round until a round ends past requeue429Ms, then fails with one estimate and one release', async () => {
      const errors = vi.spyOn(console, 'error');
      const calls = await startVertex([refused], { requeue429Ms: 3_000 });
      const id = await vertexJob();
      await send(id, 'u5');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      const requeues = errors.mock.calls.filter((c) => String(c[0]).includes(`vertex 429 on ${id}, queued again`)).length;
      errors.mockRestore();
      expect(requeues).toBeGreaterThanOrEqual(1);
      expect(calls.n).toBe((requeues + 1) * 4);
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['release', '-0.1500']]);
    });

    test('a database error on the first write that queues the job again or fails it is tried again, so neither job is left submitting to end failed_unknown', async () => {
      const late = await vertexJob();
      await pool.query(`update jobs set created_at = now() - interval '16 minutes' where id = $1`, [late]);
      // The first requeue of `fresh` and the first release of `late` (a query inside its transaction) fail as while Postgres restarts.
      const broken = new Set([late]);
      const failOnce = (sql: unknown, params: unknown) => {
        if (typeof sql === 'string' && /set status = 'queued', claimed_by = null|then status else 'failed' end/.test(sql) && broken.delete((params as string[] | undefined)?.[0] ?? '')) {
          throw new Error('Connection terminated unexpectedly');
        }
      };
      const flaky = <T extends object>(target: T): T =>
        new Proxy(target, {
          get(t, p) {
            const v = Reflect.get(t, p, t);
            if (p === 'query') return async (sql: unknown, ...a: unknown[]) => (failOnce(sql, a[0]), (v as (...x: unknown[]) => unknown).call(t, sql, ...a));
            if (p === 'connect') return async () => flaky(await (v as () => Promise<object>).call(t));
            return typeof v === 'function' ? v.bind(t) : v;
          },
        });
      const errors = vi.spyOn(console, 'error');
      const calls = await startVertex([refused, refused, refused, refused, refused, refused, refused, refused, await pictured()], {}, {}, flaky(pool));
      await send(late, 'u5');
      await waitFor('the late job to fail', async () => (await status(late)) === 'failed');
      // Made only now: resendQueued would send a job already queued ahead of `late`, and it would use up the refusals.
      const fresh = await vertexJob();
      broken.add(fresh);
      await send(fresh, 'u5');
      await waitFor('the fresh job to succeed', async () => (await status(fresh)) === 'succeeded');
      const logged = errors.mock.calls.map((c) => String(c[0]));
      errors.mockRestore();
      expect(broken.size).toBe(0);
      for (const id of [late, fresh]) expect(logged.filter((m) => m.includes(`vertex 429 on ${id}, attempt 1 to queue it again or fail it`))).toHaveLength(1);
      expect(calls.n).toBe(9);
      expect((await costs(late)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['release', '-0.1500']]);
      expect((await costs(fresh)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['actual_adjustment', '0.0000']]);
    });

    test('a seamless pattern job without a motif photo makes its two calls at submit (the motif first) and delivers one square PNG, the quilted tile, at the price it reserved', async () => {
      const calls = await startVertex([await pictured()]);
      const id = await vertexJob('0.3000'); // the route reserves two images
      await pool.query(`update jobs set feature = 'seamless_pattern', aspect = '1:1' where id = $1`, [id]);
      await send(id, 'u5');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      expect(calls.n).toBe(2);
      expect((await job(id)).provider_job_id).toMatch(/^seamless:/);
      expect((await pool.query('select mime, width, height from assets where id = $1', [(await job(id)).output_asset_id])).rows[0]).toEqual({ mime: 'image/png', width: 16, height: 16 }); // an 8 px answer, worked at 16
      // The adapter prices each call at the model's 0.15: the two come to the 0.30 this job reserved.
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.3000'], ['actual_adjustment', '0.0000']]);
    });

    test('a seamless pattern job whose second call is refused fails and books exactly the one call Google billed, not the two it reserved', async () => {
      const calls = await startVertex([await pictured(), () => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT' } }, { status: 400 })]);
      const id = await vertexJob('0.3000');
      await pool.query(`update jobs set feature = 'seamless_pattern', aspect = '1:1' where id = $1`, [id]);
      await send(id, 'u5');
      await waitFor('the job to fail', async () => (await status(id)) === 'failed');
      expect(calls.n).toBe(2);
      expect((await job(id)).error).toMatch(/^the seamless pattern stopped after 2 of 2 calls: vertex: HTTP 400/);
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.3000'], ['actual_adjustment', '-0.1500']]);
      expect(await total(id)).toEqual({ usd: '0.1500', is_final: true });
    });

    test("other failures are unchanged: a Vertex 503 fails unbilled without a retry, and another image provider's 429 ends failed_unknown with its estimate", async () => {
      const throttled: ImageProvider = {
        ...createMockImageProvider({ runMs: 300, dir: mockDir }),
        submit: async () => {
          throw new ProviderHttpError(429, '{}', 'fal submit: HTTP 429 {}');
        },
      };
      const calls = await startVertex([() => Response.json({ error: 'unavailable' }, { status: 503 })], {}, { mock: throttled });
      const [unavailable, other] = [await vertexJob(), await newImageJob('u5')];
      for (const id of [unavailable, other]) await send(id, 'u5');
      await waitFor('both jobs to end', async () => (await status(unavailable)) === 'failed' && (await status(other)) === 'failed_unknown');
      expect((await job(unavailable)).error).toMatch(/^vertex: HTTP 503/);
      expect(calls.n).toBe(1);
      expect(await total(unavailable)).toEqual({ usd: '0.0000', is_final: true });
      expect(await total(other)).toEqual({ usd: '0.1500', is_final: false });
    });
  });

  test('sends the model, resolution, ratio, quality, thinking level and view to the image adapter and books the per-image price of that level', async () => {
    await pool.query(`update model_configs set thinking_levels = '{minimal,medium,high}', thinking_prices = '{"minimal": {"1K": "0.1500", "2K": "0.3000"}, "high": {"1K": "0.2000", "2K": "0.4000"}}' where id = 'mock-image'`);
    try {
      const requests: ImageSubmitRequest[] = [];
      const id = await newImageJob('u1', { resolution: '2K', ratio: 'auto', quality: 'low', thinking: 'high', view: 'back' });
      await startImages(recording(requests));
      await send(id, 'u1');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ prompt: 'a product', ratio: 'auto', resolution: '2K', quality: 'low', thinking: 'high', view: 'back', model: { id: 'mock-image', imagePrices: { '1K': '0.2000', '2K': '0.4000' }, features: ['image', 'try_on'] } });
      expect(requests[0]!.imageUrls).toEqual([]);
      // newImageJob reserves the 2K row price, so the High price books the difference.
      expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.3000'], ['actual_adjustment', '0.1000']]);
      expect(await total(id)).toEqual({ usd: '0.4000', is_final: true });
    } finally {
      await pool.query(`update model_configs set thinking_levels = '{}', thinking_prices = null where id = 'mock-image'`);
    }
  });

  test('books GPT Image 2.5 at the price of the job’s quality, not at the row’s price for high', async () => {
    const { endpoint } = (await pool.query(`select endpoint from model_configs where id = 'mock-image'`)).rows[0];
    await pool.query(`update model_configs set endpoint = 'openai/gpt-image-2.5/flare/edit' where id = 'mock-image'`);
    try {
      const id = await newImageJob('u1', { quality: 'low', estimate: '0.0182' });
      await startImages(recording([]));
      await send(id, 'u1');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      expect(await total(id)).toEqual({ usd: '0.0182', is_final: true });
    } finally {
      await pool.query(`update model_configs set endpoint = $1 where id = 'mock-image'`, [endpoint]);
    }
  });

  test('an angle grid job makes one provider call with its saved prompt and its grid ratio, and books one image', async () => {
    const photo = randomUUID();
    await putObject(`assets/${photo}`, await sharp({ create: { width: 600, height: 800, channels: 3, background: '#ccc' } }).png().toBuffer(), 'image/png');
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'p.png', 'image/png', 1, 'ws_vet')`, [photo, `assets/${photo}`]);
    const prompt = 'Make one picture that is an exact grid of 3 columns by 2 rows: 6 equal square cells of the product in [Image1].';
    const id = randomUUID();
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, 'u1', 'team-unassigned', 'angle_grid', 'mock-image', 'mock', $2, '3:2', 0, '{"resolution": "1K", "grid": "3x2"}', $3, 'ws_vet')`,
      [id, prompt, [photo]],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, '0.1500'));
    const requests: ImageSubmitRequest[] = [];
    await startImages(recording(requests));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ prompt, ratio: '3:2', resolution: '1K', imageUrls: [`asset://${photo}`] });
    expect((await costs(id)).map((c) => [c.kind, c.usd])).toEqual([['estimate', '0.1500'], ['actual_adjustment', '0.0000']]);
    expect(await total(id)).toEqual({ usd: '0.1500', is_final: true });
  });

  // Reproduces a bug seen in the Try On bake-off of 2026-10-29 (plan A4): the Try On page sends ratio 'auto', the worker passes it on, and on 'auto'
  // Nano Banana Pro takes the ratio of the garment photo, not the person's, so a square Shopify mockup gave a square, reframed person (6 of 10 pairs).
  test.each([
    ['try_on', [[600, 800], [500, 500]], 0], // person, garment
    ['background_changer', [[600, 800], [1600, 900]], 0], // photo, reference background
    ['pose_generator', [[600, 800], [1600, 900]], 0], // the model photo, a pose photo
    ['product_recolor', [[600, 800]], 0], // the product photo, its only input
    ['print_fix', [[600, 800], [1000, 1000]], 0], // the photo to fix, the design
    ['character_swap', [[500, 500], [600, 800]], 1], // new character, target
    ['jewelry_try_on', [[500, 500], [900, 400], [600, 800]], 2], // two pieces, wearer
    ['lingerie_try_on', [[500, 500], [900, 400], [600, 800]], 2], // two pieces, model
    ['mockup_pack', [[500, 500], [600, 800]], 1], // design, the member's blank product photo
  ] as const)("a %s job at 'auto' asks the image model for the ratio of the input it keeps, not 'auto'", async (feature, sizes, kept) => {
    const asset = async ([width, height]: readonly [number, number]) => {
      const id = randomUUID();
      await putObject(`assets/${id}`, await sharp({ create: { width, height, channels: 3, background: '#ccc' } }).png().toBuffer(), 'image/png');
      await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'p.png', 'image/png', 1, 'ws_vet')`, [id, `assets/${id}`]);
      return id;
    };
    const inputs = [];
    for (const size of sizes) inputs.push(await asset(size));
    const id = randomUUID();
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, 'u1', 'team-unassigned', $2, 'mock-image', 'mock', 'p', 'auto', 0, '{"resolution": "1K"}', $3, 'ws_vet')`,
      [id, feature, inputs],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, '0.1500'));
    const requests: ImageSubmitRequest[] = [];
    await startImages(recording(requests));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(requests[0]!.imageUrls).toEqual(inputs.map((a) => `asset://${a}`));
    expect(requests[0]!.ratio, `input ${kept}`).toBe('3:4');
  });

  test('a printed mockup keeps the scene prompt it sent as the job’s sent prompt, and its own prompt as written', async () => {
    const design = randomUUID();
    await putObject(`assets/${design}`, await sharp({ create: { width: 400, height: 400, channels: 3, background: '#c33' } }).png().toBuffer(), 'image/png');
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'd.png', 'image/png', 1, 'ws_vet')`, [design, `assets/${design}`]);
    const id = randomUUID();
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, 'u1', 'team-unassigned', 'mockup_pack', 'mock-image', 'mock', 'p', '1:1', 0, '{"resolution": "1K", "product": "canvas"}', $2, 'ws_vet')`,
      [id, [design]],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, '0.1500'));
    // The scene the model draws: a grey room with a green print area for the design.
    const green = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#00ff00' } }).png().toBuffer();
    const scene = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#888' } }).composite([{ input: green, left: 150, top: 150 }]).png().toBuffer();
    const requests: ImageSubmitRequest[] = [];
    await startImages(recording(requests, async () => `data:image/png;base64,${scene.toString('base64')}`));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    expect(requests[0]!.imageUrls).toEqual([]);
    const j = await job(id);
    expect([j.prompt, j.enhanced_prompt, j.enhance]).toEqual(['p', requests[0]!.prompt, false]);
  });

  describe('the product check', () => {
    beforeAll(async () => {
      await pool.query(`insert into workspaces (id, name) values ('ws_qc_partner', 'QC Partner Co') on conflict do nothing`);
      // Test-only: what a job's qc was at the moment it turned succeeded, and a way to make one named job lose the settle the moment its check is marked.
      await pool.query(`create table qc_at_settle (job_id text primary key, qc jsonb); create table qc_lose_settle (job_id text primary key)`);
      await pool.query(`create function qc_test_hook() returns trigger language plpgsql as $$
        begin
          if new.status = 'succeeded' and old.status <> 'succeeded' then insert into qc_at_settle values (new.id, new.qc); end if;
          if new.qc->>'status' = 'pending' and old.qc is null and exists (select 1 from qc_lose_settle where job_id = new.id) then new.status := 'failed'; end if;
          return new;
        end $$`);
      await pool.query(`create trigger qc_test_hook before update on jobs for each row execute function qc_test_hook()`);
    });
    afterAll(() => pool.query(`drop trigger qc_test_hook on jobs; drop function qc_test_hook(); drop table qc_at_settle, qc_lose_settle`));
    afterEach(() => vi.unstubAllEnvs());

    /** A queued job of this feature whose first input is a product photo in the bucket, with its estimate booked. */
    async function productJob(feature: string, o: { isMock?: boolean; workspace?: string; params?: Record<string, string>; input?: string } = {}): Promise<string> {
      const workspace = o.workspace ?? 'ws_vet';
      let input = o.input;
      if (!input) {
        input = randomUUID();
        await putObject(`assets/${input}`, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c00' } }).png().toBuffer(), 'image/png');
        await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'p.png', 'image/png', 1, $3)`, [input, `assets/${input}`, workspace]);
      }
      const id = randomUUID();
      await pool.query(
        `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, is_mock, workspace_id)
         values ($1, 'u1', 'team-unassigned', $2, 'mock-image', 'mock', 'p', '3:4', 0, $3, $4, $5, $6)`,
        [id, feature, JSON.stringify({ resolution: '1K', ...o.params }), [input], o.isMock ?? false, workspace],
      );
      await withTransaction(pool, (tx) => reserve(tx, id, '0.1500'));
      return id;
    }

    /** A checker that counts its calls and answers what `answer` gives. */
    function checking(answer: () => Promise<Awaited<ReturnType<QcChecker>>>) {
      const c: { calls: number; check: QcChecker } = { calls: 0, check: async () => (c.calls++, answer()) };
      return c;
    }

    async function startChecked(qc: QcChecker, image: ImageProvider = createMockImageProvider({ runMs: 300, dir: mockDir }), options: Partial<WorkerOptions> = {}): Promise<RunningWorker> {
      const w = await startWorker({ pool, connectionString: testDb.url, providers: { mock: counting(300) }, imageProviders: { mock: image }, qc, options: { ...FAST, ...options } });
      workers.push(w);
      return w;
    }

    const llmRows = async (id: string) => (await pool.query(`select usd::text from cost_entries where ref = $1`, [`llm:qc:${id}`])).rows;

    test('an enabled job settles succeeded with its output and a pending check, then the verdict lands with one llm:qc row', async () => {
      vi.stubEnv('CVS_QC_FEATURES', 'listing_set');
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const c = checking(async () => (await gate, { status: 'flagged', reasons: ['print_changed'], issues: [{ type: 'print', note: 'text changed' }], costUsd: 0.0021, provider: 'fal', model: 'm' }));
      const id = await productJob('listing_set');
      await startChecked(c.check);
      await send(id, 'u1');
      const settled = await waitFor('the job to succeed', async () => {
        const j = await job(id);
        return j.status === 'succeeded' && j;
      });
      // The row as settle wrote it (recorded by the trigger below) already had its pending check: it was written before settle.
      expect((await pool.query(`select qc from qc_at_settle where job_id = $1`, [id])).rows).toEqual([{ qc: expect.objectContaining({ status: 'pending' }) }]);
      expect(settled.output_asset_id).not.toBeNull();
      expect(settled.qc).toMatchObject({ status: 'pending', pendingAt: expect.any(String) });
      release();
      await waitFor('the verdict', async () => (await job(id)).qc.status === 'flagged');
      expect((await job(id)).qc).toMatchObject({ status: 'flagged', reasons: ['print_changed'], costUsd: 0.0021, pendingAt: settled.qc.pendingAt });
      expect(await llmRows(id)).toEqual([{ usd: '0.0021' }]);
      expect(c.calls).toBe(1);
      expect(await total(id)).toEqual({ usd: '0.1521', is_final: true });
    });

    test('a checker that throws leaves the job succeeded with its rows and finished_at, and writes error', async () => {
      vi.stubEnv('CVS_QC_FEATURES', 'listing_set');
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const id = await productJob('listing_set');
      await startChecked(checking(async () => (await gate, Promise.reject(new Error('fal down')))).check);
      await send(id, 'u1');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      const [before, rows] = [await job(id), await costs(id)];
      release();
      await waitFor('the error', async () => (await job(id)).qc.status === 'error');
      const after = await job(id);
      expect([after.status, after.finished_at, after.output_asset_id]).toEqual(['succeeded', before.finished_at, before.output_asset_id]);
      expect(await costs(id)).toEqual(rows);
    });

    test('a job that loses the settle after its check was marked keeps no pending check and is never checked', async () => {
      vi.stubEnv('CVS_QC_FEATURES', 'listing_set');
      const c = checking(async () => ({ status: 'ok', issues: [], costUsd: 0.002, provider: 'fal', model: 'm' }));
      const id = await productJob('listing_set');
      await pool.query(`insert into qc_lose_settle values ($1)`, [id]);
      await startChecked(c.check);
      await send(id, 'u1');
      await waitFor('the job to lose its settle', async () => (await status(id)) === 'failed');
      await waitFor('the pending check to be dropped', async () => (await job(id)).qc === null);
      await new Promise((r) => setTimeout(r, 500));
      expect(c.calls).toBe(0);
    });

    test('no check is sent for a feature not listed, a mock job with the real checker, a partner workspace or a late delivery', async () => {
      vi.stubEnv('CVS_QC_FEATURES', 'listing_set');
      const c = checking(async () => ({ status: 'ok', issues: [], costUsd: 0.002, provider: 'fal', model: 'm' }));
      const out = join(mockDir, `${randomUUID()}.png`);
      await mkdir(mockDir, { recursive: true });
      await writeFile(out, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#00c' } }).png().toBuffer());
      const inner = createMockImageProvider({ runMs: 300, dir: mockDir });
      // The late job's provider answers succeeded at once; the others run as the mock does.
      const image: ImageProvider = { ...inner, status: async (j) => (j.providerJobId === 'mock:late' ? { state: 'succeeded', outputUrl: pathToFileURL(out).href, costUsd: 0.15, costSource: 'estimate' } : inner.status(j)) };
      const unlisted = await productJob('product_recolor', { params: { color: '#111111' } });
      const mock = await productJob('listing_set', { isMock: true });
      const partner = await productJob('listing_set', { workspace: 'ws_qc_partner' });
      const late = await productJob('listing_set');
      await pool.query(
        // With the pending check a worker that died between marking and settling left behind.
        `update jobs set status = 'timed_out', error = 'timed out', provider_job_id = 'mock:late', started_at = now() - interval '1 hour', finished_at = now(), claimed_by = 'gone',
                qc = '{"status": "pending", "pendingAt": "2026-11-30T08:00:00.000Z"}' where id = $1`,
        [late],
      );
      await startChecked(c.check, image);
      for (const id of [unlisted, mock, partner]) await send(id, 'u1');
      for (const id of [unlisted, mock, partner, late]) await waitFor(`job ${id} to succeed`, async () => (await status(id)) === 'succeeded');
      await new Promise((r) => setTimeout(r, 1_000));
      expect((await pool.query(`select qc from jobs where id = any($1)`, [[unlisted, mock, partner, late]])).rows).toEqual([{ qc: null }, { qc: null }, { qc: null }, { qc: null }]);
      expect(c.calls).toBe(0);
    });

    test('a multi-angle view that completes its Run is checked and still queues the turntable', async () => {
      vi.stubEnv('CVS_QC_FEATURES', 'multi_angle');
      const c = checking(async () => ({ status: 'ok', issues: [], costUsd: 0.002, provider: 'fal', model: 'm' }));
      const batch = randomUUID();
      const first = await productJob('multi_angle', { params: { batch, view: 'right' } });
      const input = (await job(first)).input_asset_ids[0];
      await pool.query(`update jobs set status = 'succeeded', output_asset_id = $2 where id = $1`, [first, input]);
      for (const view of ['three-quarter-right', 'back-three-quarter-right', 'back', 'back-three-quarter-left', 'left']) {
        const v = await productJob('multi_angle', { params: { batch, view }, input });
        await pool.query(`update jobs set status = 'succeeded', output_asset_id = $2 where id = $1`, [v, input]);
      }
      const last = await productJob('multi_angle', { params: { batch, view: 'three-quarter-left' }, input });
      await startChecked(c.check);
      await send(last, 'u1');
      await waitFor('the check', async () => (await job(last)).qc?.status === 'ok');
      expect(await boss.findJobs(TURNTABLE_QUEUE, { key: turntableKey(batch, input) })).toHaveLength(1);
    });

    test('the qc queue never retries a check and keeps one per job', () => {
      expect(QC_QUEUE_OPTIONS).toEqual({ policy: 'exclusive', retryLimit: 0, expireInSeconds: 90 });
      expect(QC_QUEUE_OPTIONS.expireInSeconds * 1000).toBeGreaterThan(QC_TIMEOUT_MS);
    });
  });

  describe('the face score', () => {
    const fixture = (name: string) => readFile(new URL(`./fixtures/face/${name}.jpg`, import.meta.url));

    /** A job of this feature whose first input is the model photo (the same person as the output the provider returns, mirrored), run to the end; its face_match and status. */
    async function runWithModelPhoto(feature: string): Promise<{ status: string; face_match: unknown }> {
      const modelId = randomUUID();
      await putObject(`assets/${modelId}`, await fixture('person-a'), 'image/jpeg');
      await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'input', $2, 'm.jpg', 'image/jpeg', 1, 'ws_vet')`, [modelId, `assets/${modelId}`]);
      const out = join(mockDir, `${randomUUID()}.jpg`);
      await mkdir(mockDir, { recursive: true });
      await writeFile(out, await fixture('person-a-flipped'));
      const id = randomUUID();
      await pool.query(
        `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
         values ($1, 'u1', 'team-unassigned', $2, 'mock-image', 'mock', 'p', '3:4', 0, '{"resolution": "1K"}', $3, 'ws_vet')`,
        [id, feature, [modelId]],
      );
      await withTransaction(pool, (tx) => reserve(tx, id, '0.1500'));
      await startImages(recording([], async () => pathToFileURL(out).href));
      await send(id, 'u1');
      await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
      const j = await job(id);
      return { status: j.status, face_match: j.face_match };
    }

    test("a pose generator result gets its face likeness to the model photo, and another feature's result gets none", async () => {
      const pose = await runWithModelPhoto('pose_generator');
      expect(pose.face_match).toMatchObject({ score: expect.any(Number) });
      expect((pose.face_match as { score: number }).score).toBeGreaterThanOrEqual(0.5);
      expect((await runWithModelPhoto('try_on')).face_match).toBeNull();
    });

    test('a scoring error leaves the job succeeded with no face_match', async () => {
      vi.mocked(faceMatch).mockRejectedValueOnce(new Error('no wasm'));
      expect(await runWithModelPhoto('pose_generator')).toEqual({ status: 'succeeded', face_match: null });
    });
  });

  test('closestRatio picks the offered ratio nearest the upright photo, and auto when the model offers none', async () => {
    const photo = (width: number, height: number, orientation = 1) =>
      sharp({ create: { width, height, channels: 3, background: '#ccc' } }).withMetadata({ orientation }).jpeg().toBuffer();
    const ratios = ['auto', '1:1', '3:4', '4:3', '9:16', '16:9'];
    expect(await closestRatio(await photo(400, 600), ratios)).toBe('3:4'); // 2:3 is not offered
    expect(await closestRatio(await photo(1080, 1920), ratios)).toBe('9:16');
    expect(await closestRatio(await photo(1920, 1080, 6), ratios)).toBe('9:16'); // a phone photo stored landscape, shown portrait
    expect(await closestRatio(await photo(500, 500), ['auto'])).toBe('auto');
  });

  test('stores a JPEG under its own type and extension, whatever name the provider gave it', async () => {
    const jpg = join(mockDir, `${randomUUID()}.bin`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48', '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', jpg]);
    const id = await newImageJob('u1');
    await startImages(recording([], async () => pathToFileURL(jpg).href));
    await send(id, 'u1');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    const a = (await pool.query(`select mime, filename, width, height from assets where id = (select output_asset_id from jobs where id = $1)`, [id])).rows[0];
    expect(a).toEqual({ mime: 'image/jpeg', filename: `image-${id.slice(0, 8)}.jpg`, width: 64, height: 48 });
  });

  /** A half-transparent PNG of this size, as a file URL for the mock image provider to hand back. */
  async function bigPng(width: number, height: number): Promise<{ url: string; bytes: Buffer }> {
    const file = join(mockDir, `${randomUUID()}.png`);
    await mkdir(mockDir, { recursive: true });
    const bytes = await sharp({ create: { width, height, channels: 4, background: { r: 200, g: 50, b: 50, alpha: 0.5 } } }).png().toBuffer();
    await writeFile(file, bytes);
    return { url: pathToFileURL(file).href, bytes };
  }

  test('a large image gets a JPEG preview no longer than 1024 px as its poster, and the original stays as it came', async () => {
    const png = await bigPng(1296, 1728);
    const id = await newImageJob('u2');
    await startImages(recording([], async () => png.url));
    await send(id, 'u2');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    const j = await job(id);
    const out = (await pool.query(`select mime, bytes, width, height, s3_key from assets where id = $1`, [j.output_asset_id])).rows[0];
    expect(out).toMatchObject({ mime: 'image/png', bytes: png.bytes.length, width: 1296, height: 1728 });
    expect(Buffer.from(await getObject(out.s3_key)).equals(png.bytes)).toBe(true);
    const p = (await pool.query(`select kind, mime, bytes, width, height, s3_key, owner_id from assets where id = $1`, [j.poster_asset_id])).rows[0];
    expect(p).toMatchObject({ kind: 'output', mime: 'image/jpeg', width: 768, height: 1024, owner_id: 'u2' });
    const meta = await sharp(await getObject(p.s3_key)).metadata();
    expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual(['jpeg', 768, 1024, false]);
    expect(p.bytes).toBeLessThan(out.bytes);
  });

  test('a preview that fails leaves the poster empty and the job still succeeds', async () => {
    const png = await bigPng(1600, 1200);
    const cut = join(mockDir, `${randomUUID()}.png`);
    await writeFile(cut, png.bytes.subarray(0, 60)); // a PNG header ffprobe reads but sharp refuses
    const id = await newImageJob('u2');
    await startImages(recording([], async () => pathToFileURL(cut).href));
    await send(id, 'u2');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    const j = await job(id);
    expect(j.output_asset_id).not.toBeNull();
    expect(j.poster_asset_id).toBeNull();
    expect((await pool.query(`select count(*)::int as n from assets where filename = $1`, [`preview-${id.slice(0, 8)}.jpg`])).rows[0].n).toBe(0);
  });

  test('the backfill counts image jobs without a preview on a dry run, makes them with apply, and finds none it can make the second time', async () => {
    const png = await bigPng(1200, 1600);
    const id = await newImageJob('u3');
    await startImages(recording([], async () => png.url));
    await send(id, 'u3');
    await waitFor('the job to succeed', async () => (await status(id)) === 'succeeded');
    // An image job from before previews: no poster.
    const made = (await job(id)).poster_asset_id;
    await pool.query('update jobs set poster_asset_id = null where id = $1', [id]);
    await pool.query('delete from assets where id = $1', [made]);
    const db = createDb(pool);
    const lines: string[] = [];
    const dry = await backfillPreviews(pool, db, false, (l) => lines.push(l));
    expect(dry.found).toBeGreaterThanOrEqual(1);
    expect(dry.made).toBe(0);
    expect((await job(id)).poster_asset_id).toBeNull();
    expect(lines.at(-1)).toMatch(/dry run/);

    const applied = await backfillPreviews(pool, db, true, (l) => lines.push(l));
    const poster = (await job(id)).poster_asset_id;
    expect(poster).not.toBeNull();
    const p = (await pool.query(`select kind, mime, width, height, owner_id, s3_key from assets where id = $1`, [poster])).rows[0];
    expect(p).toMatchObject({ kind: 'output', mime: 'image/jpeg', width: 768, height: 1024, owner_id: 'u3' });
    expect((await sharp(await getObject(p.s3_key)).metadata()).format).toBe('jpeg');
    // The cut PNG of the test above can never have a preview, so it stays a failure on every run; a video job is never found.
    expect(applied).toEqual({ found: dry.found, made: dry.found - applied.failed, failed: applied.failed });
    const again = await backfillPreviews(pool, db, true, (l) => lines.push(l));
    expect(again).toEqual({ found: applied.failed, made: 0, failed: applied.failed });
    expect((await job(id)).poster_asset_id).toBe(poster);
  });

  test('fails an output that is not an image but keeps the estimate, because the provider billed it', async () => {
    const text = join(mockDir, `${randomUUID()}.png`);
    await mkdir(mockDir, { recursive: true });
    await writeFile(text, 'not an image');
    const id = await newImageJob('u1');
    await startImages(recording([], async () => pathToFileURL(text).href));
    await send(id, 'u1');
    await waitFor('the job to fail', async () => (await status(id)) === 'failed');
    expect((await job(id)).error).toBe('the output is not a PNG, JPEG or WebP image');
    expect((await job(id)).output_asset_id).toBeNull();
    expect(await total(id)).toEqual({ usd: '0.1500', is_final: true });
  });

  test('releases the estimate when the provider fails the image job without billing', async () => {
    const id = await newImageJob('u1', { prompt: `a product ${MOCK_FAIL}` });
    await startImages(createMockImageProvider({ runMs: 300, dir: mockDir }));
    await send(id, 'u1');
    await waitFor('the job to fail', async () => (await status(id)) === 'failed');
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
  });

  test('an input the adapter refuses before any call fails the job and releases its estimate, where any other submit error keeps it', async () => {
    const refusing: ImageProvider = {
      ...createMockImageProvider({ runMs: 300, dir: mockDir }),
      submit: async (req) => {
        throw req.prompt === 'refuse' ? new ImageReadError('the image (6001x4000) is larger than the 24 MP the Upscale price covers') : new Error('connection reset');
      },
    };
    const refused = await newImageJob('u1', { prompt: 'refuse' });
    await startImages(refusing);
    await send(refused, 'u1');
    await waitFor('the job to fail', async () => (await status(refused)) === 'failed');
    expect((await job(refused)).error).toMatch(/larger than the 24 MP/);
    expect(await total(refused)).toEqual({ usd: '0.0000', is_final: true });
    expect((await costs(refused)).map((c) => c.kind)).toEqual(['estimate', 'release']);

    const unknown = await newImageJob('u1');
    await send(unknown, 'u1');
    await waitFor('the job to end unknown', async () => (await status(unknown)) === 'failed_unknown');
    expect((await total(unknown)).is_final).toBe(false);
  });

  test('without an image adapter the job fails before any call and releases its estimate', async () => {
    const id = await newImageJob('u1');
    workers.push(await startWorker({ pool, connectionString: testDb.url, providers: { mock: counting(300) }, options: FAST }));
    await send(id, 'u1');
    await waitFor('the job to fail', async () => (await status(id)) === 'failed');
    expect((await job(id)).error).toBe('no adapter for provider mock');
    expect(await total(id)).toEqual({ usd: '0.0000', is_final: true });
  });
});

describe('the purge schedule', () => {
  test('is registered once a day at 03:00 Ho Chi Minh time, however many workers start', async () => {
    await start(counting(300));
    await start(counting(300));
    const purge = (await boss.getSchedules()).filter((s) => s.name === 'purge');
    expect(purge).toHaveLength(1);
    expect(purge[0]).toMatchObject({ cron: '0 3 * * *', timezone: 'Asia/Ho_Chi_Minh' });
  });
});

describe('Smart Remake', () => {
  test('the reconcile pass leaves remakes alone while REA_REMAKE_ENABLED is unset, and closes a stale one once it is set', async () => {
    // No remake is queued here, so a subscribed worker runs none; the key is dropped anyway so none could reach fal.
    delete process.env.FAL_KEY;
    delete process.env.FAL_KEY_NEXT;
    await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, workspace_id) values ('an-sweep', 'u1', 'team-unassigned', 's', 'succeeded', 'ws_vet')`);
    await pool.query(`insert into remakes (id, user_id, team_id, analysis_id, shots, status, started_at, workspace_id) values ('rm-sweep', 'u1', 'team-unassigned', 'an-sweep', '[1]', 'running', now() - interval '1 day', 'ws_vet')`);
    const remake = async () => (await pool.query(`select status from remakes where id = 'rm-sweep'`)).rows[0].status;
    await (await start(counting(300))).reconcile();
    expect(await remake()).toBe('running');
    process.env.REA_REMAKE_ENABLED = '1';
    try {
      await (await start(counting(300))).reconcile();
      expect(await remake()).toBe('failed');
    } finally {
      delete process.env.REA_REMAKE_ENABLED;
    }
  });
});

describe('reference-video analysis', () => {
  test('the reconcile pass fails an analysis a stopped worker left running, with REA_ANALYZE_ENABLED unset too', async () => {
    await pool.query(`insert into analyses (id, user_id, team_id, source_key, status, started_at, workspace_id) values ('an-stale', 'u1', 'team-unassigned', 's', 'running', now() - interval '1 day', 'ws_vet')`);
    await (await start(counting(300))).reconcile();
    expect((await pool.query(`select status, error from analyses where id = 'an-stale'`)).rows[0]).toEqual({ status: 'failed', error: 'the worker stopped before the analysis finished' });
  });
});

describe('the duration backfill', () => {
  test('a dry run writes nothing; --apply sets the length of a clip that has none; --apply-cost books a Motion Control clip that plays less than asked once, as a manual_adjustment', async () => {
    const file = join(mockDir, `${randomUUID()}-backfill.mp4`);
    await mkdir(mockDir, { recursive: true });
    await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '3.7', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
    await putObject('assets/bf-video', await readFile(file), 'video/mp4');
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('bf-video', 'u1', 'output', 'assets/bf-video', 'bf.mp4', 'video/mp4', 10, 'ws_vet')`);
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, feature, status, output_asset_id, workspace_id)
       values ('bf-job', 'u1', 'team-unassigned', 'mock-sample', 'fal', 'p', '9:16', 6, '{}', 'motion_control', 'succeeded', 'bf-video', 'ws_vet')`,
    );
    for (const [kind, usd, final] of [['estimate', '0.7560', false], ['actual_adjustment', '0.0000', true]] as const) {
      await pool.query(
        `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, is_final, workspace_id)
         select $2, $3, to_char(created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM'), (created_at at time zone 'Asia/Ho_Chi_Minh')::date, user_id, team_id, id, $4, workspace_id from jobs where id = $1`,
        ['bf-job', kind, usd, final],
      );
    }
    const lines: string[] = [];
    const length = async () => (await pool.query(`select duration_ms from assets where id = 'bf-video'`)).rows[0].duration_ms;
    const adjustments = async () => (await pool.query(`select usd::text as usd, note from cost_entries where ref = 'motion-output-seconds:bf-job'`)).rows;

    await backfillDurations(pool, { apply: false, applyCost: false }, (l) => lines.push(l));
    expect(await length()).toBeNull();
    expect(await adjustments()).toEqual([]);
    expect(lines.find((l) => l.startsWith('bf-job'))).toMatch(/^bf-job \| motion_control \| 6 \| 3\.7\d \| 0\.7560 \| 0\.5040$/);

    await backfillDurations(pool, { apply: true, applyCost: false }, () => undefined);
    expect(await length()).toBeCloseTo(3700, -2);
    expect(await adjustments()).toEqual([]);

    // The length is recorded now, yet the cost is still pending, so a later run with --apply-cost finds the job.
    for (let run = 0; run < 2; run++) await backfillDurations(pool, { apply: true, applyCost: true }, () => undefined);
    expect(await adjustments()).toEqual([{ usd: '-0.2520', note: expect.stringContaining('bf-job'.slice(0, 8)) }]);
    expect((await pool.query(`select usd::text from job_costs where job_id = 'bf-job'`)).rows[0].usd).toBe('0.7560'); // the job's own rows are untouched
  });
});

describe('storyboard', () => {
  /** A clip job of the board's batch, sent like a render sends it. */
  async function clipJob(boardId: string, prompt: string, retryOf?: string): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, params, input_asset_ids, retry_of, workspace_id) values ($1, 'u1', 'team-unassigned', 'mock-sample', 'mock', $2, '9:16', 5, $3, '{}', $4, 'ws_vet')`,
      [id, prompt, JSON.stringify({ batch: boardId }), retryOf ?? null],
    );
    await withTransaction(pool, (tx) => reserve(tx, id, '0.5000'));
    await send(id, 'u1');
    return id;
  }
  const board = async (id: string) => (await pool.query('select * from storyboards where id = $1', [id])).rows[0];

  test('idea -> draft -> render -> one clip fails -> its History retry -> one joined MP4, and a restarted worker joins a board whose clips finished meanwhile', async () => {
    const id = randomUUID();
    await pool.query(
      `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, idea, aspect, model_id, duration_s) values ($1, $2, 'u1', 'team-unassigned', 'ws_vet', 'A hoodie [e2e-fail-clip]', '9:16', 'mock-sample', 5)`,
      [id, randomUUID()],
    );
    const worker = await startWorker({ pool, connectionString: testDb.url, providers: { mock: counting(300) }, storyboard: fakeStoryboardWriter, options: FAST });
    workers.push(worker);
    await boss.send(STORYBOARD_QUEUE, { id, step: 'write' }, storyboardSendOptions({ id, step: 'write' }));
    await waitFor('the scenes', async () => (await board(id)).status === 'draft');
    const scenes = (await board(id)).scenes as StoryboardScene[];
    expect(scenes).toHaveLength(3);
    expect((await pool.query(`select count(*)::int as n from cost_entries where ref like $1`, [`llm:storyboard:${id}:%`])).rows[0].n).toBe(1);

    // The render (PR2's route) claims the board and makes one clip job per scene; scene 2's motion fails on the mock provider.
    await pool.query(`update storyboards set status = 'rendering', rev = rev + 1 where id = $1`, [id]);
    const clips: string[] = [];
    for (const s of scenes) clips.push(await clipJob(id, s.motion));
    await pool.query(`update storyboards set scenes = $2 where id = $1`, [id, JSON.stringify(scenes.map((s, i) => ({ ...s, clipJobId: clips[i] })))]);
    await waitFor('the clips to end', async () => (await pool.query(`select count(*)::int as n from jobs where id = any($1) and status in ('succeeded', 'failed')`, [clips])).rows[0].n === 3);
    expect(await status(clips[1]!)).toBe('failed');
    await worker.reconcile();
    expect((await board(id)).status).toBe('rendering'); // never joins with a failed clip

    const retry = await clipJob(id, 'Slow push-in on the product.', clips[1]);
    await waitFor('the join', async () => (await board(id)).status === 'succeeded');
    const b = await board(id);
    expect(b.output_clip_ids).toEqual([clips[0], retry, clips[2]]);
    const out = (await pool.query(`select s3_key, mime, owner_id, workspace_id from assets where id = $1`, [b.output_asset_id])).rows[0];
    expect([out.mime, out.owner_id, out.workspace_id]).toEqual(['video/mp4', 'u1', 'ws_vet']);
    expect(await hasObject(out.s3_key)).toBe(true);
    expect(Number((await pool.query(`select count(*) from cost_entries where ref like $1`, [`llm:storyboard:${id}:%`])).rows[0].count)).toBe(1); // the join is free

    // A board whose clips finished while no worker was running is joined by the next worker's reconcile.
    await worker.stop();
    workers.splice(workers.indexOf(worker), 1);
    const later = randomUUID();
    await pool.query(
      `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, idea, aspect, model_id, duration_s, status, scenes) values ($1, $2, 'u1', 'team-unassigned', 'ws_vet', 'An idea', '9:16', 'mock-sample', 5, 'rendering', $3)`,
      [later, randomUUID(), JSON.stringify([clips[0], retry, clips[2]].map((clipJobId, i) => ({ key: `k${i}`, vi: 'v', image: 'i', motion: 'm', redos: 0, clipJobId })))],
    );
    await pool.query(`update jobs set params = jsonb_set(params, '{batch}', to_jsonb($2::text)) where id = any($1)`, [[clips[0], retry, clips[2]], later]);
    await start(counting(300));
    await waitFor('the restarted join', async () => (await board(later)).status === 'succeeded');
  });
});
