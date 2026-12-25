// Work one route hands to another inside the same request: a job made by POST /api/jobs itself (its checks, the caps, the ledger and the queue, so its answer is a
// direct Run's), and a finished result copied into a new input of the caller's (an output is not an input, so a job cannot name it). POST /api/assets/copy,
// the custom app Run and the storyboard routes share them.
import { insertAssets } from '@cvs/db/assets';
import { POST as createJob } from '@/app/api/jobs/route';
import { COPY_HOURLY_LIMIT } from '@/app/api/assets/samples/route';
import { CONFIRM_HEADER, chargedRequests, inProcessRequests } from '@/lib/agent-access';
import { db, mp4DurationMs, sniffImage, sniffVideo, storedSize } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { LIVE_CLIP } from '@/lib/clips';
import { MAX_SAMPLE_BYTES } from '@/lib/samples';
import { deleteObject, getObject, putObject } from '@/lib/storage';

/**
 * POST /api/jobs with `body`, as the caller of `request` (its cookie or agent session, its workspace header); the answer is the jobs route's own. `chargedUsd`:
 * the caller (a paid storyboard route) already confirmed and charged an agent its total, of which this job's share is `chargedUsd`, so the job asks no confirm of
 * its own and is refused (409 confirm_stale) if it now costs more (chargedRequests); its guard, caps, ledger and audit are unchanged.
 */
export function runJob(request: Request, body: Record<string, unknown>, { chargedUsd }: { chargedUsd?: string } = {}): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  if (chargedUsd !== undefined) headers.delete(CONFIRM_HEADER);
  const job = new Request(new URL('/api/jobs', request.url), { method: 'POST', headers, body: JSON.stringify(body) });
  // An MCP tool's run (lib/mcp/context.ts) hands its in-process session on to the job it makes.
  if (inProcessRequests.has(request)) inProcessRequests.add(job);
  if (chargedUsd !== undefined) chargedRequests.set(job, chargedUsd);
  return createJob(job);
}

export interface CopiedAsset {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  durationMs?: number;
}

/**
 * Copies a finished result (`assetId`, the output of a job) into a new input asset of `userId` in `workspaceId`. The result is the caller's own (from History) or a live
 * Library clip of the workspace (LIVE_CLIP, the rule that lets every member read it, owner decision 2026-11-20); an Admin gets no more than that. An MP4 clip (its length
 * from the file's header, else from the job's duration) or a JPEG, PNG or WebP image, of at most 50 MB. A clip's poster, its first frame (at most 480 px wide,
 * apps/worker/src/media.ts extractPoster), counts as its result too: the print fix opens a clip on it. An image job's poster does not: it is a downscaled tile preview
 * (imagePreview, at most 1024 px) of a picture the tools copy whole. Refused (as an error response) with 404, 413, 415, or 429 beyond COPY_HOURLY_LIMIT new inputs an hour.
 */
export async function copyResult(userId: string, workspaceId: string, assetId: string): Promise<{ asset: CopiedAsset; error?: never } | { asset?: never; error: Response }> {
  const found = (
    await pool.query(
      `select a.s3_key, a.bytes, a.mime, j.duration_s from assets a join jobs j on (j.output_asset_id = a.id or (j.poster_asset_id = a.id and j.duration_s > 0))
        where a.id = $1 and (a.owner_id = $2 or (${LIVE_CLIP})) and a.workspace_id = $3 and j.workspace_id = $3 and a.kind = 'output' and a.mime in ('video/mp4', 'image/png', 'image/jpeg', 'image/webp') and a.deleted_at is null and j.deleted_at is null and j.purged_at is null`,
      [assetId, userId, workspaceId],
    )
  ).rows[0] as { s3_key: string; bytes: number; mime: string; duration_s: number } | undefined;
  if (!found) return { error: Response.json({ error: 'the result does not exist, or is neither yours nor in the Library' }, { status: 404 }) };
  if (found.bytes > MAX_SAMPLE_BYTES) return { error: Response.json({ error: 'the result is larger than 50 MB' }, { status: 413 }) };
  const { n } = (await pool.query(`select count(*)::int as n from assets where owner_id = $1 and kind = 'input' and created_at > now() - interval '1 hour'`, [userId])).rows[0];
  if (n + 1 > COPY_HOURLY_LIMIT) return { error: Response.json({ error: `at most ${COPY_HOURLY_LIMIT} new files an hour; try again later` }, { status: 429 }) };
  const bytes = new Uint8Array(await new Response(await getObject(found.s3_key)).arrayBuffer());
  const video = found.mime === 'video/mp4';
  const mime = video ? (sniffVideo(bytes) ? 'video/mp4' : null) : sniffImage(bytes);
  if (!mime) return { error: Response.json({ error: video ? 'the clip is not an MP4 video' : 'the result is not a JPEG, PNG or WebP image' }, { status: 415 }) };
  const id = crypto.randomUUID();
  const row = {
    id,
    ownerId: userId,
    workspaceId,
    kind: 'input' as const,
    s3Key: `assets/${id}`,
    filename: `history-${id.slice(0, 8)}.${video ? 'mp4' : mime === 'image/jpeg' ? 'jpg' : mime.slice(6)}`,
    mime,
    bytes: bytes.length,
    ...storedSize(bytes),
    durationMs: video ? (mp4DurationMs(bytes) ?? found.duration_s * 1000) : null,
  };
  try {
    await putObject(row.s3Key, bytes, row.mime);
    await insertAssets(db, [row]);
  } catch (e) {
    // No row points at the object, so remove it rather than leave an orphan.
    await Promise.allSettled([deleteObject(row.s3Key)]);
    throw e;
  }
  return { asset: { id, filename: row.filename, mime: row.mime, bytes: row.bytes, durationMs: row.durationMs ?? undefined } };
}
