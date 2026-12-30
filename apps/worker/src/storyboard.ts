// The storyboard video app's background steps (@cvs/core/storyboard): `write` asks the LLM for a board's scenes (or one scene again), `join` joins its
// clips into one MP4 once every scene's clip succeeded. The scene images and clips are normal jobs the web creates; their `params.batch` ties them to the
// board. Every step is guarded by the board's status, so a repeat, a late answer or a second worker changes nothing; closeStoryboards re-drives or closes
// the boards a stopped worker left.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Chat } from '@cvs/core/analysis/translate';
import { bookLlm, withTransaction } from '@cvs/core/ledger';
import { startsOnImage } from '@cvs/core/providers/fal';
import { clipReady as ready, effectiveClips, rewriteScene, type StoryboardScene, writeStoryboard } from '@cvs/core/storyboard';
import { COMPRESS_TIMEOUT_MS, concatClips, stillSlot } from './media';
import { MOCK_FAIL } from './mock-provider';
import { storeVideo } from './remake';
import { deleteObject, downloadObject, putObject } from './storage';
import type { WorkerDeps } from './worker';

type Pool = WorkerDeps['pool'];

/** The chat that writes scenes, with who answers it, for the ledger. */
export interface StoryboardWriter {
  chat: Chat;
  provider: string;
  model: string;
}

export interface StoryboardSeams {
  read?: (key: string) => Promise<Uint8Array>;
  write?: (key: string, body: Uint8Array, contentType: string) => Promise<void>;
  remove?: (key: string) => Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

/** The crossfade at each join of a board's clips, in seconds (an owner decision, with no option for the user); a clip sent with an end frame joins with a cut. */
const JOIN_FADE_S = 0.3;

/** A write or a join older than this is taken for lost: the queue's expiry, which covers the longest one. */
export const STORYBOARD_STALE_MS = 600_000;

/**
 * Writes the scenes of a board in `writing`: the whole board, or the one scene `writing_scene` names. Its cost is booked whatever the answer, as the call was
 * billed; the scenes are stored only while the board is still in the `writing` it was read in (same `rev`), so a late answer after the reconcile closed it
 * changes nothing. A failed whole-board write leaves the board `failed`; a failed one-scene rewrite puts it back to `draft` with the error, its scenes unchanged.
 */
export async function runStoryboardWrite(pool: Pool, writer: StoryboardWriter | undefined, id: string): Promise<void> {
  const b = (await pool.query(`select idea, aspect, duration_s, product_name, scenes, writing_scene, rev from storyboards where id = $1 and status = 'writing' and deleted_at is null`, [id])).rows[0];
  if (!b) return;
  let costUsd: number | null = null;
  const book = () => (writer ? bookLlm(pool, { storyboard: id, step: `write:${b.rev}` }, { costUsd, provider: writer.provider, model: writer.model }) : Promise.resolve(false));
  try {
    if (!writer) throw new Error('no scene writer: OPENAI_API_KEY or FAL_KEY is not set');
    const chat: Chat = async (...args) => {
      const r = await writer.chat(...args);
      costUsd = r.costUsd;
      return r;
    };
    const input = { idea: b.idea as string, aspect: b.aspect as string, seconds: b.duration_s as number, product: b.product_name as string | null };
    const current = b.scenes as StoryboardScene[];
    const scenes = b.writing_scene ? await rewriteScene(input, current, current.findIndex((s) => s.key === b.writing_scene), chat) : await writeStoryboard(input, chat);
    await withTransaction(pool, async (tx) => {
      await tx.query(`update storyboards set scenes = $3, status = 'draft', writing_scene = null, error = null, rev = rev + 1, status_at = now() where id = $1 and status = 'writing' and rev = $2`, [id, b.rev, JSON.stringify(scenes)]);
      await book();
    });
  } catch (e) {
    await book().catch((err) => console.error(`worker: storyboard ${id}: could not book ${costUsd} USD; the monthly invoice (invoice_diff) will carry it:`, err));
    await pool.query(
      `update storyboards set status = case when writing_scene is null then 'failed' else 'draft' end, writing_scene = null, error = $3, rev = rev + 1, status_at = now()
        where id = $1 and status = 'writing' and rev = $2`,
      [id, b.rev, message(e)],
    );
    throw e;
  }
}

/**
 * Moves a `rendering` board whose every scene's effective clip succeeded to `joining`; true when this call did, so the caller sends the one join. Called after a
 * clip settles (the job's `params.batch` names the board) and by the reconcile loop; two calls at once move it once.
 */
export async function claimJoin(pool: Pool, id: string): Promise<boolean> {
  const { scenes, clips } = await effectiveClips(pool, id);
  if (scenes.length === 0 || !clips.every(ready)) return false;
  const { rowCount } = await pool.query(`update storyboards set status = 'joining', attempts = 0, status_at = now() where id = $1 and status = 'rendering' and deleted_at is null`, [id]);
  return rowCount === 1;
}

/**
 * Settles the seamless video of a `rendering` board (storyboards.seamless_job_id, one job for every scene). Once its job succeeded, the board keeps its own copy of the
 * job's clip as its video (`succeeded`, nothing to join), stored as a joined video is, so deleting the job in History leaves the board's video alone; two settles at once
 * keep one copy. Once it failed for good, or succeeded but its clip was deleted before it was copied, the board goes back to `draft` with the error, so either button can
 * run again. A timed-out or unknown job may still deliver, so it fails the board only once its cost is closed (job_costs). The job's price was booked, or refunded, on the
 * job like any other. With `jobId`, only that job's board; without it, every board (the reconcile loop). A copy that fails is logged and tried again by the reconcile
 * loop. Returns how many boards it settled.
 */
export async function settleSeamless(pool: Pool, jobId?: string, seams: StoryboardSeams = {}): Promise<number> {
  // A web process that stopped between queueing the job and saving its id leaves the board without it: adopt the seamless job its batch names from this run.
  await pool.query(
    `update storyboards s set seamless_job_id = j.id, rev = s.rev + 1
       from jobs j join model_configs mc on mc.id = j.model
      where s.status = 'rendering' and s.seamless_job_id is null and s.deleted_at is null and j.params->>'batch' = s.id
        and 'storyboard' = any(mc.features) and j.created_at >= s.rendered_at and ($1::text is null or j.id = $1)`,
    [jobId ?? null],
  );
  const live =`exists (select 1 from assets a where a.id = j.output_asset_id and a.deleted_at is null)`;
  const failed = await pool.query(
    `update storyboards s set status = 'draft', error = case when j.status = 'succeeded' then 'the video was deleted before the board kept it' else coalesce(j.error, j.status) end,
            rendered_at = null, rev = s.rev + 1, status_at = now()
       from jobs j
      where j.id = s.seamless_job_id and s.status = 'rendering' and s.deleted_at is null and ($1::text is null or j.id = $1)
        and (j.status = 'failed' or (j.status = 'succeeded' and not ${live})
             or (j.status in ('timed_out', 'failed_unknown') and exists (select 1 from job_costs c where c.job_id = j.id and c.is_final)))`,
    [jobId ?? null],
  );
  let settled = failed.rowCount ?? 0;
  const done = await pool.query(
    `select s.id, s.user_id, s.workspace_id, j.id as job_id, a.s3_key from storyboards s join jobs j on j.id = s.seamless_job_id join assets a on a.id = j.output_asset_id and a.deleted_at is null
      where s.status = 'rendering' and s.deleted_at is null and j.status = 'succeeded' and ($1::text is null or j.id = $1)`,
    [jobId ?? null],
  );
  for (const b of done.rows) {
    const dir = await mkdtemp(join(tmpdir(), 'cvs-storyboard-'));
    try {
      const file = join(dir, 'seamless.mp4');
      if (seams.read) await writeFile(file, await seams.read(b.s3_key));
      else await downloadObject(b.s3_key, file);
      const outputId = await storeVideo(pool, seams.write ?? putObject, b, file, `storyboard-${b.id.slice(0, 8)}.mp4`);
      const kept = await pool.query(
        `update storyboards set status = 'succeeded', output_asset_id = $3, output_clip_ids = array[$2], error = null, finished_at = now(), rev = rev + 1, status_at = now()
          where id = $1 and status = 'rendering' and seamless_job_id = $2`,
        [b.id, b.job_id, outputId],
      );
      if (kept.rowCount) settled++;
      else {
        // Another settle kept its copy first: this one is nobody's.
        await pool.query('delete from assets where id = $1', [outputId]);
        await (seams.remove ?? deleteObject)(`assets/${outputId}`);
      }
    } catch (e) {
      console.error(`worker: storyboard ${b.id}: could not keep the seamless video; the reconcile loop tries again:`, e);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return settled;
}

/** The board a just-settled clip job belongs to, when that board is rendering and the clip completed it; undefined otherwise (a seamless video's job settles its board here). */
export async function joinDueAfter(pool: Pool, jobId: string, seams: StoryboardSeams = {}): Promise<string | undefined> {
  if (await settleSeamless(pool, jobId, seams)) return undefined;
  const board = (await pool.query(`select s.id from jobs j join storyboards s on s.id = j.params->>'batch' where j.id = $1 and s.status = 'rendering' and s.deleted_at is null`, [jobId])).rows[0]?.id as string | undefined;
  return board && (await claimJoin(pool, board)) ? board : undefined;
}

/**
 * Joins a `joining` board's clips into its output (free, no ledger row) and marks it `succeeded`. Idempotent: a board already joined from the same clips is
 * only marked; a second join that finishes after the first drops its own file. A clip that is gone or not succeeded fails the board with the reason. ffmpeg
 * runs in one of the worker's shared slots, killed at COMPRESS_TIMEOUT_MS or when `signal` aborts; an abort leaves the board `joining` for the reconcile loop.
 */
export async function runStoryboardJoin(pool: Pool, id: string, signal?: AbortSignal, seams: StoryboardSeams = {}, timeoutMs = COMPRESS_TIMEOUT_MS): Promise<void> {
  const b = (await pool.query(`select user_id, workspace_id, output_asset_id, output_clip_ids from storyboards where id = $1 and status = 'joining' and deleted_at is null`, [id])).rows[0];
  if (!b) return;
  const fail = (error: string) => pool.query(`update storyboards set status = 'failed', error = $2, status_at = now(), finished_at = now() where id = $1 and status = 'joining'`, [id, error]);
  const { clips } = await effectiveClips(pool, id);
  const missing = clips.findIndex((c) => !ready(c));
  if (missing >= 0) {
    await fail(`the clip of scene ${missing + 1} is ${clips[missing]?.gone ? 'deleted' : clips[missing] ? clips[missing]!.status : 'missing'}`);
    return;
  }
  const ids = clips.map((c) => c!.jobId);
  const outputLive = b.output_asset_id && (await pool.query(`select 1 from assets where id = $1 and deleted_at is null`, [b.output_asset_id])).rowCount;
  if (outputLive && JSON.stringify(b.output_clip_ids) === JSON.stringify(ids)) {
    await pool.query(`update storyboards set status = 'succeeded', error = null, status_at = now(), finished_at = coalesce(finished_at, now()) where id = $1 and status = 'joining'`, [id]);
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'cvs-storyboard-'));
  let outputId: string | undefined;
  try {
    const keys = new Map((await pool.query(`select id, s3_key from assets where id = any($1::text[]) and deleted_at is null`, [clips.map((c) => c!.outputAssetId)])).rows.map((r) => [r.id as string, r.s3_key as string]));
    const files: string[] = [];
    for (const [i, c] of clips.entries()) {
      const key = keys.get(c!.outputAssetId!);
      if (!key) throw new Error(`the clip of scene ${i + 1} is gone`);
      files.push(join(dir, `clip-${i}.mp4`));
      if (seams.read) await writeFile(files[i]!, await seams.read(key));
      else await downloadObject(key, files[i]!, signal);
    }
    const out = join(dir, 'storyboard.mp4');
    // A clip that ends on the next scene's still flows into the next clip when that one starts on the still (a retry may run on a reference twin): that join is a cut.
    await stillSlot(() => concatClips(files, out, { audio: true, fade: JOIN_FADE_S, largest: true, cuts: clips.map((c, k) => c!.endFrame && startsOnImage(clips[k + 1]?.endpoint ?? '')), signal, timeoutMs }));
    outputId = await storeVideo(pool, seams.write ?? putObject, b, out, `storyboard-${id.slice(0, 8)}.mp4`);
    const done = await pool.query(
      `update storyboards set status = 'succeeded', output_asset_id = $2, output_clip_ids = $3, error = null, status_at = now(), finished_at = now() where id = $1 and status = 'joining'`,
      [id, outputId, ids],
    );
    if (done.rowCount) return;
    // Another join finished first, or the board was re-rendered meanwhile: this file is nobody's.
    await pool.query('delete from assets where id = $1', [outputId]).catch((e) => console.error(`worker: storyboard ${id}: cleanup:`, e));
    await (seams.remove ?? deleteObject)(`assets/${outputId}`).catch((e) => console.error(`worker: storyboard ${id}: cleanup:`, e));
  } catch (e) {
    if (signal?.aborted) throw e; // stopping or expired: the reconcile loop sends the join again
    await fail(`the clips could not be joined: ${message(e)}`);
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The reconcile loop's step for boards a stopped worker left: a write older than `staleMs` is closed (`failed`, or back to `draft` for a one-scene rewrite);
 * a join older than it is sent once more, then `failed`; a `rendering` board whose clips all succeeded (a crash between a clip's settle and its join) is
 * moved to `joining` and sent; a seamless video whose job settled settles its board (settleSeamless; a failed one is seen only here, as a job's success alone calls joinDueAfter). `send` sends one join.
 */
export async function closeStoryboards(pool: Pool, send: (id: string) => Promise<unknown>, staleMs = STORYBOARD_STALE_MS, seams: StoryboardSeams = {}): Promise<void> {
  const stale = `status_at < now() - ($1::float8 * interval '1 millisecond') and deleted_at is null`;
  await pool.query(
    `update storyboards set status = case when writing_scene is null then 'failed' else 'draft' end, writing_scene = null, error = 'the scenes were not written in time', rev = rev + 1, status_at = now()
      where status = 'writing' and ${stale}`,
    [staleMs],
  );
  await pool.query(`update storyboards set status = 'failed', error = 'the clips were not joined in time', status_at = now(), finished_at = now() where status = 'joining' and attempts >= 1 and ${stale}`, [staleMs]);
  const { rows } = await pool.query(`update storyboards set attempts = attempts + 1, status_at = now() where status = 'joining' and attempts = 0 and ${stale} returning id`, [staleMs]);
  for (const r of rows) await send(r.id);
  const rendering = await pool.query(`select id from storyboards where status = 'rendering' and deleted_at is null`);
  for (const r of rendering.rows) if (await claimJoin(pool, r.id)) await send(r.id);
  await settleSeamless(pool, undefined, seams);
}

/**
 * The e2e worker's stand-in (CVS_FAKE_SUGGEST=1, never with a key): three fixed scenes, or one for a rewrite, at a small cost so the daily write count sees
 * it; an idea with `[e2e-fail-clip]` puts MOCK_FAIL in scene 2's motion, so its clip fails on the mock provider every time. No network.
 */
export const fakeStoryboardWriter: StoryboardWriter = {
  provider: 'mock',
  model: 'fake',
  chat: async (_system, user) => {
    const input = JSON.parse(user) as { idea: string; rewrite?: number };
    const scene = (n: number) => ({
      vi: `Scene ${n}: the product in frame.`, // English: this file may hold no Vietnamese (check-english)
      image: `Scene ${n}: the product on a clean table in soft daylight.`,
      motion: `Slow push-in on the product${n === 2 && input.idea.includes('[e2e-fail-clip]') ? ` ${MOCK_FAIL}` : ''}.`,
    });
    const scenes = input.rewrite === undefined ? [1, 2, 3].map(scene) : [scene(input.rewrite + 1)];
    return { text: JSON.stringify({ scenes }), costUsd: 0.001 };
  },
};
