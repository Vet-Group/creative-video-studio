// The storyboard steps against a disposable database: clips are read from and written to memory, ffmpeg runs for real on tiny clips.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { startsOnImage } from '@cvs/core/providers/fal';
import { effectiveClips, type StoryboardScene } from '@cvs/core/storyboard';
import { createPool } from '@cvs/db/client';
import { createTestDatabase } from '@cvs/db/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { probeSeconds, probeSize, requireFfmpeg } from './media';
import { claimJoin, closeStoryboards, fakeStoryboardWriter, joinDueAfter, runStoryboardJoin, runStoryboardWrite, type StoryboardWriter, settleSeamless } from './storyboard';

const run = promisify(execFile);
const testDb = await createTestDatabase();
const pool = createPool(testDb.url, 6);
const store = new Map<string, Uint8Array>();
const seams = { read: async (key: string) => store.get(key)!, write: async (key: string, body: Uint8Array) => void store.set(key, body), remove: async (key: string) => void store.delete(key) };
let model = '';
let dir = '';
let clipBytes: Uint8Array;
let smallBytes: Uint8Array;

beforeAll(async () => {
  await pool.query(`insert into users (id, email, name) values ('u1', 'u1@example.test', 'u1')`);
  model = (await pool.query(`select id from model_configs where kind = 'video' and not ('storyboard' = any(features)) limit 1`)).rows[0].id;
  dir = await mkdtemp(join(tmpdir(), 'cvs-storyboard-test-'));
  const file = join(dir, 'clip.mp4');
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-t', '1', '-i', 'testsrc=size=128x224:rate=24', '-f', 'lavfi', '-t', '1', '-i', 'sine=frequency=440', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  clipBytes = new Uint8Array(await readFile(file));
  const small = join(dir, 'small.mp4');
  await run(requireFfmpeg(), ['-y', '-v', 'error', '-i', file, '-vf', 'scale=64:112', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'copy', small]);
  smallBytes = new Uint8Array(await readFile(small));
});

afterAll(async () => {
  await pool.end();
  await testDb.drop();
  await rm(dir, { recursive: true, force: true });
});

const scene = (key: string, o: Partial<StoryboardScene> = {}): StoryboardScene => ({ key, vi: `Cảnh ${key}`, image: `Image ${key}`, motion: `Motion ${key}`, redos: 0, ...o });

async function board(o: { status?: string; scenes?: StoryboardScene[]; writingScene?: string; agoMs?: number; attempts?: number } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, idea, aspect, model_id, duration_s, status, scenes, writing_scene, status_at, attempts)
     values ($1, $2, 'u1', 'team-unassigned', 'ws_vet', 'A hoodie for cold mornings', '9:16', 'veo-3.1-lite', 6, $3, $4, $5, now() - ($6::float8 * interval '1 millisecond'), $7)`,
    [id, randomUUID(), o.status ?? 'writing', JSON.stringify(o.scenes ?? []), o.writingScene ?? null, o.agoMs ?? 0, o.attempts ?? 0],
  );
  return id;
}

/** A clip job of the board's batch, with a stored clip when it succeeded. */
async function clip(boardId: string, o: { status?: string; retryOf?: string; batch?: string; createdAt?: string; model?: string; end?: string; bytes?: Uint8Array } = {}): Promise<string> {
  const id = randomUUID();
  const status = o.status ?? 'succeeded';
  let output: string | null = null;
  if (status === 'succeeded') {
    output = randomUUID();
    store.set(`assets/${output}`, o.bytes ?? clipBytes);
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ($1, 'u1', 'output', $2, 'c.mp4', 'video/mp4', 1, 'ws_vet')`, [output, `assets/${output}`]);
  }
  await pool.query(
    `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, params, input_asset_ids, status, retry_of, output_asset_id, workspace_id, created_at)
     values ($1, 'u1', 'team-unassigned', $2, 'mock', 'p', '9:16', 5, $3, '{}', $4, $5, $6, 'ws_vet', coalesce($7::timestamptz, now()))`,
    [id, o.model ?? model, JSON.stringify({ batch: o.batch ?? boardId, ...(o.end && { endAssetId: o.end }) }), status, o.retryOf ?? null, output, o.createdAt ?? null],
  );
  return id;
}

/** A rendering board whose scenes' clips are the given jobs (made by `clips(boardId)`). */
async function rendering(clips: (id: string) => Promise<string[]>): Promise<{ id: string; jobs: string[] }> {
  const id = await board({ status: 'rendering' });
  const jobs = await clips(id);
  await pool.query(`update storyboards set scenes = $2 where id = $1`, [id, JSON.stringify(jobs.map((j, i) => scene(`k${i}`, { clipJobId: j })))]);
  return { id, jobs };
}

const row = async (id: string) => (await pool.query(`select * from storyboards where id = $1`, [id])).rows[0];
const llm = async (id: string) => (await pool.query(`select ref, usd::text, provider from cost_entries where ref like $1 order by ref`, [`llm:storyboard:${id}:%`])).rows;
const outputs = async (id: string) => Number((await pool.query(`select count(*) from assets where filename = $1`, [`storyboard-${id.slice(0, 8)}.mp4`])).rows[0].count);

describe('write', () => {
  test('writes a board to draft with one llm row, and a repeat does nothing', async () => {
    const id = await board();
    await runStoryboardWrite(pool, fakeStoryboardWriter, id);
    const b = await row(id);
    expect([b.status, b.rev, b.error, (b.scenes as StoryboardScene[]).length]).toEqual(['draft', 1, null, 3]);
    expect(await llm(id)).toEqual([{ ref: `llm:storyboard:${id}:write:0`, usd: '0.0010', provider: 'mock' }]);
    await runStoryboardWrite(pool, fakeStoryboardWriter, id);
    expect((await row(id)).rev).toBe(1);
    expect(await llm(id)).toHaveLength(1);
  });

  test('rewrites one scene, keeping the others, and books it as its own write', async () => {
    const id = await board({ scenes: [scene('a', { imageJobId: 'img-a' }), scene('b'), scene('c')], writingScene: 'a' });
    await pool.query(`update storyboards set rev = 4 where id = $1`, [id]);
    await runStoryboardWrite(pool, fakeStoryboardWriter, id);
    const b = await row(id);
    expect([b.status, b.writing_scene, b.rev]).toEqual(['draft', null, 5]);
    expect(b.scenes[0]).toMatchObject({ key: 'a', vi: 'Scene 1: the product in frame.', imageJobId: 'img-a', stale: true });
    expect(b.scenes.slice(1)).toEqual([scene('b'), scene('c')]);
    expect((await llm(id)).map((r) => r.ref)).toEqual([`llm:storyboard:${id}:write:4`]);
  });

  test('a bad answer fails the board with the reason and still books the call; a failed one-scene rewrite goes back to draft unchanged', async () => {
    const bad: StoryboardWriter = { provider: 'fal', model: 'm', chat: async () => ({ text: 'no JSON here', costUsd: 0.002 }) };
    const id = await board();
    await expect(runStoryboardWrite(pool, bad, id)).rejects.toThrow('not JSON');
    expect([(await row(id)).status, (await row(id)).error]).toEqual(['failed', 'storyboard: the answer is not JSON']);
    expect(await llm(id)).toEqual([{ ref: `llm:storyboard:${id}:write:0`, usd: '0.0020', provider: 'fal' }]);

    const scenes = [scene('a'), scene('b'), scene('c')];
    const one = await board({ scenes, writingScene: 'b' });
    await expect(runStoryboardWrite(pool, bad, one)).rejects.toThrow();
    expect([(await row(one)).status, (await row(one)).scenes]).toEqual(['draft', scenes]);

    const none = await board();
    await expect(runStoryboardWrite(pool, undefined, none)).rejects.toThrow('no scene writer');
    expect((await row(none)).status).toBe('failed');
  });

  test('the e2e writer puts MOCK_FAIL in scene 2 only for an idea that asks for it', async () => {
    const ask = async (idea: string) => JSON.parse((await fakeStoryboardWriter.chat('', JSON.stringify({ idea }), 1)).text).scenes.map((s: { motion: string }) => s.motion.includes('MOCK_FAIL'));
    expect(await ask('A hoodie [e2e-fail-clip]')).toEqual([false, true, false]);
    expect(await ask('A hoodie')).toEqual([false, false, false]);
  });
});

describe('join', () => {
  test('two triggers after the last clip make one join and one output with every clip, in scene order, and a repeat does nothing', async () => {
    // Scene 1 was made again on a smaller model.
    const { id, jobs } = await rendering(async (b) => [await clip(b, { bytes: smallBytes }), await clip(b), await clip(b, { status: 'running' })]);
    expect(await joinDueAfter(pool, jobs[0]!)).toBeUndefined(); // scene 3 still running
    await pool.query(`update jobs set status = 'succeeded', output_asset_id = (select output_asset_id from jobs where id = $2) where id = $1`, [jobs[2], jobs[1]]);
    const claims = await Promise.all([joinDueAfter(pool, jobs[2]!), joinDueAfter(pool, jobs[1]!)]);
    expect(claims.filter(Boolean)).toEqual([id]);
    expect((await row(id)).status).toBe('joining');

    await Promise.all([runStoryboardJoin(pool, id, undefined, seams), runStoryboardJoin(pool, id, undefined, seams)]);
    const b = await row(id);
    expect([b.status, b.output_clip_ids, b.error]).toEqual(['succeeded', jobs, null]);
    expect(store.get(`assets/${b.output_asset_id}`)?.length).toBeGreaterThan(0);
    const joined = join(dir, 'joined.mp4');
    await writeFile(joined, store.get(`assets/${b.output_asset_id}`)!);
    expect(Math.abs((await probeSeconds(joined)) - 2.4)).toBeLessThanOrEqual(0.15); // three 1 s clips, each join a 0.3 s crossfade
    expect(await probeSize(joined)).toEqual({ width: 128, height: 224 }); // the small first clip does not shrink the others
    expect(await outputs(id)).toBe(1);
    await runStoryboardJoin(pool, id, undefined, seams);
    expect((await row(id)).output_asset_id).toBe(b.output_asset_id);
  });

  test('a clip that ends on the next scene’s still joins it with a cut when the next clip starts on that still; the other joins still crossfade', async () => {
    const models = (await pool.query(`select id, endpoint from model_configs where kind = 'video'`)).rows as { id: string; endpoint: string }[];
    const onImage = models.find((m) => startsOnImage(m.endpoint))!.id;
    const reference = models.find((m) => !startsOnImage(m.endpoint))!.id; // a BytePlus twin a retry may land on
    const seconds = async (id: string) => {
      expect(await claimJoin(pool, id)).toBe(true);
      await runStoryboardJoin(pool, id, undefined, seams);
      const b = await row(id);
      expect(b.status).toBe('succeeded');
      const joined = join(dir, `joined-${id}.mp4`);
      await writeFile(joined, store.get(`assets/${b.output_asset_id}`)!);
      return probeSeconds(joined);
    };
    const { id } = await rendering(async (b) => [await clip(b, { end: 'still-2' }), await clip(b, { model: onImage }), await clip(b)]);
    expect((await effectiveClips(pool, id)).clips.map((c) => c?.endFrame)).toEqual([true, false, false]);
    expect((await effectiveClips(pool, id)).clips[1]?.endpoint).toBe(models.find((m) => m.id === onImage)!.endpoint);
    expect(Math.abs((await seconds(id)) - 2.7)).toBeLessThanOrEqual(0.15); // three 1 s clips: a cut, then one 0.3 s crossfade
    // the next clip on a reference model does not start on the still: both joins crossfade
    const twin = await rendering(async (b) => [await clip(b, { end: 'still-2' }), await clip(b, { model: reference }), await clip(b)]);
    expect(Math.abs((await seconds(twin.id)) - 2.4)).toBeLessThanOrEqual(0.15);
  });

  test('a join sent again for a board already joined from the same clips keeps its output', async () => {
    const { id, jobs } = await rendering(async (b) => [await clip(b), await clip(b), await clip(b)]);
    expect(await claimJoin(pool, id)).toBe(true);
    await runStoryboardJoin(pool, id, undefined, seams);
    const first = (await row(id)).output_asset_id;
    await pool.query(`update storyboards set status = 'joining' where id = $1`, [id]); // a re-join of the same clips
    await runStoryboardJoin(pool, id, undefined, seams);
    expect([(await row(id)).status, (await row(id)).output_asset_id, (await row(id)).output_clip_ids]).toEqual(['succeeded', first, jobs]);
    expect(await outputs(id)).toBe(1);
  });

  test('a board with a failed clip never joins; a join that finds one fails the board with the scene', async () => {
    const { id } = await rendering(async (b) => [await clip(b), await clip(b, { status: 'failed' }), await clip(b)]);
    expect(await claimJoin(pool, id)).toBe(false);
    expect((await row(id)).status).toBe('rendering');
    await pool.query(`update storyboards set status = 'joining' where id = $1`, [id]);
    await runStoryboardJoin(pool, id, undefined, seams);
    expect([(await row(id)).status, (await row(id)).error]).toEqual(['failed', 'the clip of scene 2 is failed']);
    expect(await outputs(id)).toBe(0);
  });

  test("a History retry of a failed clip is adopted and joins; a rerun of it is not", async () => {
    const { id, jobs } = await rendering(async (b) => [await clip(b), await clip(b, { status: 'failed', createdAt: '2026-11-30T01:00:00Z' }), await clip(b)]);
    const rerun = await clip(id, { createdAt: '2026-11-30T02:00:00Z' }); // same batch, no retry_of
    expect(await joinDueAfter(pool, rerun)).toBeUndefined();
    const failedRetry = await clip(id, { status: 'failed', retryOf: jobs[1], createdAt: '2026-11-30T03:00:00Z' });
    const retry = await clip(id, { retryOf: failedRetry, createdAt: '2026-11-30T04:00:00Z' }); // a retry of the retry
    expect((await effectiveClips(pool, id)).clips.map((c) => c?.jobId)).toEqual([jobs[0], retry, jobs[2]]);
    expect(await joinDueAfter(pool, retry)).toBe(id);
    await runStoryboardJoin(pool, id, undefined, seams);
    expect([(await row(id)).status, (await row(id)).output_clip_ids]).toEqual(['succeeded', [jobs[0], retry, jobs[2]]]);
  });

  test('a clip deleted before the join fails the board; a clip of another board is never counted', async () => {
    const { id, jobs } = await rendering(async (b) => [await clip(b), await clip(b), await clip(b)]);
    await pool.query(`update jobs set deleted_at = now() where id = $1`, [jobs[0]]);
    expect(await claimJoin(pool, id)).toBe(false);
    const other = await clip(randomUUID(), { retryOf: jobs[0] }); // another batch
    expect((await effectiveClips(pool, id)).clips[0]?.jobId).toBe(jobs[0]);
    expect(await joinDueAfter(pool, other)).toBeUndefined();
  });
});

describe('closeStoryboards (a simulated restart)', () => {
  test('closes a write left 601 s, re-sends a join left 601 s once then fails it, and sends the join of a rendering board whose clips all succeeded', async () => {
    const writing = await board({ agoMs: 601_000 });
    const rewriting = await board({ agoMs: 601_000, scenes: [scene('a'), scene('b'), scene('c')], writingScene: 'a' });
    const fresh = await board({ agoMs: 1_000 });
    const joining = (await rendering(async (b) => [await clip(b), await clip(b), await clip(b)])).id;
    await pool.query(`update storyboards set status = 'joining', status_at = now() - interval '601 seconds' where id = $1`, [joining]);
    const done = (await rendering(async (b) => [await clip(b), await clip(b), await clip(b)])).id;
    const open = (await rendering(async (b) => [await clip(b), await clip(b, { status: 'running' }), await clip(b)])).id;

    const sent: string[] = [];
    await closeStoryboards(pool, async (id) => sent.push(id));
    expect([(await row(writing)).status, (await row(writing)).error]).toEqual(['failed', 'the scenes were not written in time']);
    expect([(await row(rewriting)).status, (await row(rewriting)).writing_scene]).toEqual(['draft', null]);
    expect((await row(fresh)).status).toBe('writing');
    expect([(await row(joining)).status, (await row(joining)).attempts]).toEqual(['joining', 1]);
    expect([(await row(done)).status, (await row(open)).status]).toEqual(['joining', 'rendering']);
    expect(sent.sort()).toEqual([joining, done].sort());

    sent.length = 0;
    await closeStoryboards(pool, async (id) => sent.push(id)); // the re-send is fresh: nothing to do
    expect(sent).toEqual([]);
    await pool.query(`update storyboards set status_at = now() - interval '601 seconds' where id = $1`, [joining]);
    await closeStoryboards(pool, async (id) => sent.push(id));
    expect([(await row(joining)).status, (await row(joining)).error, sent]).toEqual(['failed', 'the clips were not joined in time', []]);
  });
});

describe('seamless video', () => {
  /** A rendering board whose seamless video is one clip job in `status` (and older per-scene clips that must never be joined). */
  async function seamless(status: string): Promise<{ id: string; job: string }> {
    const { id } = await rendering(async (b) => [await clip(b), await clip(b), await clip(b)]);
    const job = await clip(id, { status });
    await pool.query(`update storyboards set seamless_job_id = $2, scenes = (select jsonb_agg(e - 'clipJobId') from jsonb_array_elements(scenes) e) where id = $1`, [id, job]);
    return { id, job };
  }

  test('a succeeded job gives the board its own copy of the clip at once, with no join; a repeat or a second settle at once keeps one copy', async () => {
    const { id, job } = await seamless('succeeded');
    const answers = await Promise.all([joinDueAfter(pool, job, seams), settleSeamless(pool, job, seams)]);
    expect(answers[0]).toBeUndefined();
    const out = (await pool.query(`select output_asset_id from jobs where id = $1`, [job])).rows[0].output_asset_id;
    const b = await row(id);
    expect([b.status, b.output_clip_ids, b.error, b.finished_at !== null]).toEqual(['succeeded', [job], null, true]);
    expect(b.output_asset_id).not.toBe(out);
    expect(await outputs(id)).toBe(1);
    expect(Buffer.from(store.get(`assets/${b.output_asset_id}`)!).equals(Buffer.from(clipBytes))).toBe(true);
    expect(await settleSeamless(pool, job, seams)).toBe(0);
    expect(await outputs(id)).toBe(1);

    // Deleting the job in History, down to its purge, leaves the board's video playing.
    await pool.query(`update jobs set deleted_at = now(), output_asset_id = null where id = $1`, [job]);
    await pool.query(`delete from assets where id = $1`, [out]);
    const after = await row(id);
    expect([after.status, after.output_asset_id]).toEqual(['succeeded', b.output_asset_id]);
    expect((await pool.query(`select deleted_at from assets where id = $1`, [b.output_asset_id])).rows).toEqual([{ deleted_at: null }]);
  });

  test('a succeeded job whose clip was deleted before the board kept it puts the board back to draft', async () => {
    const { id, job } = await seamless('succeeded');
    await pool.query(`update assets set deleted_at = now() where id = (select output_asset_id from jobs where id = $1)`, [job]);
    expect(await settleSeamless(pool, job, seams)).toBe(1);
    expect([(await row(id)).status, (await row(id)).error, await outputs(id)]).toEqual(['draft', 'the video was deleted before the board kept it', 0]);
  });

  test('a failed job puts the board back to draft with its error; a timed-out one only once its cost is closed; a running one waits', async () => {
    const failed = await seamless('failed');
    await pool.query(`update jobs set error = 'fal: content policy' where id = $1`, [failed.job]);
    const running = await seamless('running');
    const timedOut = await seamless('timed_out');
    await closeStoryboards(pool, async () => {}, undefined, seams);
    expect([(await row(failed.id)).status, (await row(failed.id)).error, (await row(failed.id)).rendered_at, (await row(failed.id)).seamless_job_id]).toEqual(['draft', 'fal: content policy', null, failed.job]);
    expect((await row(running.id)).status).toBe('rendering');
    expect((await row(timedOut.id)).status).toBe('rendering');
    // close24h gave up on it: its cost is closed (released), so it can no longer deliver.
    await pool.query(
      `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, provider, model, is_final, workspace_id) values ('release', 0, '2026-12', '2026-12-01', 'u1', 'team-unassigned', $1, 'mock', $2, true, 'ws_vet')`,
      [timedOut.job, model],
    );
    await closeStoryboards(pool, async () => {}, undefined, seams);
    expect([(await row(timedOut.id)).status, (await row(timedOut.id)).error]).toEqual(['draft', 'timed_out']);
  });

  test('a board whose seamless job was queued but whose id was never saved adopts the job of this run from its batch', async () => {
    const id = await board({ status: 'rendering', scenes: [scene('k0'), scene('k1'), scene('k2')] });
    await pool.query(`update storyboards set rendered_at = now() - interval '1 minute' where id = $1`, [id]);
    const old = await clip(id, { status: 'failed', model: 'kling-4.0-seamless', createdAt: new Date(Date.now() - 3_600_000).toISOString() });
    const job = await clip(id, { model: 'kling-4.0-seamless' });
    await closeStoryboards(pool, async () => {}, undefined, seams);
    const b = await row(id);
    expect([b.status, b.seamless_job_id, b.output_clip_ids, await outputs(id)]).toEqual(['succeeded', job, [job], 1]);
    expect(b.seamless_job_id).not.toBe(old);
  });

  test('a rendering seamless board never joins its scenes’ old clips', async () => {
    const { id } = await seamless('running');
    expect(await claimJoin(pool, id)).toBe(false);
  });
});
