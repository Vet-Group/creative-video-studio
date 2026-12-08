import { createHash } from 'node:crypto';
import { insertAssets, keptInputs } from '@cvs/db/assets';
import { pool } from '@/lib/auth';
import { audioDurationMs, db, MAX_AUDIO_BYTES, MAX_BYTES, MAX_FILENAME, MAX_FILES, MAX_VIDEO_BYTES, mp4DurationMs, readUploadForm, sniffAudio, sniffImage, sniffVideo } from '@/lib/assets';
import { ERP_PERSONAL_WORKSPACE } from '@/lib/erp-personal';
import { guard } from '@/lib/session';
import { isUploadSlot } from '@/lib/upload-slots';
import { deleteObject, putObject } from '@/lib/storage';

/** Cut a file name to MAX_FILENAME code points (never splitting a surrogate pair), keeping a short extension. */
function shortName(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= MAX_FILENAME) return name;
  const dot = chars.lastIndexOf('.');
  const ext = dot > 0 && chars.length - dot <= 10 ? chars.slice(dot) : [];
  return [...chars.slice(0, MAX_FILENAME - ext.length), ...ext].join('');
}

/**
 * Upload 1-4 input files (multipart field `file`), all or nothing: JPEG/PNG/WebP images of at most 10 MB, or MP4/MOV videos (Motion Control's reference)
 * of at most 20 MB whose header gives their length (`durationMs`), or MP3/WAV clips (Create video's reference audio) of at most 15 MB, measured the same way.
 * The type comes from the magic bytes. An optional `storeId` field tags the files with the store chosen on the page; it must be a store that is not hidden.
 * An optional `slot` field (lib/upload-slots.ts) records the form slot the files went into, for the uploaded-photos picker's filter; another value is ignored.
 * A file the caller already has (the same bytes, by SHA-256) is not stored again: its existing input comes back in its place.
 */
/** The photo of a slot the caller used before, by `?recent=`: the feature and the input's place (1-based) in its jobs. */
const RECENT: Record<string, { feature: string; at: number }> = {
  'marketing-product': { feature: 'marketing', at: 2 },
  'try-on-model': { feature: 'try_on', at: 1 },
};

/** How many photos `?recent=uploads` lists. */
export const UPLOADS_LIMIT = 60;
/** New pictures and clips a member may add an hour (uploads and copies, as COPY_HOURLY_LIMIT counts them), so a loop cannot fill the file store. */
export const UPLOAD_HOURLY_LIMIT = 100;
/** SQL for every image a job (alias `j`) ran from: its inputs and Create video's end frame, as the worker's purge counts them. */
const imagesOf = (j: string) => `${j}.input_asset_ids || coalesce(string_to_array(${j}.params->>'endAssetId', ','), '{}')`;

/**
 * `?recent=marketing-product`: the caller's own product photos from their UGC Marketing Studio jobs (the second input), for the product slot's My products
 * dialog (Fash's My Products); `?recent=try-on-model`: the model photos of their Try On jobs (the first input), for the model picker's My models. Newest use
 * first, each once, at most 12. Photos of the Advanced and Unboxing formats (the product's place varies) and deleted files are left out.
 * `?recent=uploads`: every photo the caller uploaded on any page, for the shared uploaded-photos picker; newest upload first, at most UPLOADS_LIMIT.
 * Deleted files, videos and audio are left out, and so is a photo that only deleted jobs ran from: the purge removes it once those are purged.
 * `&storeId=` keeps the photos uploaded with that store chosen; without it, every store and none. `&slot=` keeps the photos of that form slot (lib/upload-slots.ts).
 * A file kept in several copies (uploaded before uploads were hashed, or used by a job) shows once, as its newest copy. The picture of a saved AI model is left out: the pickers list it as a model.
 */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const params = new URL(request.url).searchParams;
  const key = params.get('recent') ?? '';
  if (key === 'uploads') {
    const { rows } = await pool.query(
      `select id, filename from (
         select distinct on (coalesce(nullif(a.sha256, 'unreadable'), a.id)) a.id, a.filename, a.created_at from assets a
          where a.owner_id = $1 and a.workspace_id = $5 and a.kind = 'input' and a.deleted_at is null and a.mime like 'image/%'
            and ($3::text is null or a.store_id = $3) and ($4::text is null or a.slot = $4)
            and not exists (select 1 from fashion_models f where f.asset_id = a.id and f.deleted_at is null)
            and (exists (select 1 from jobs j where a.id = any(${imagesOf('j')}) and j.deleted_at is null)
              or not exists (select 1 from jobs j where a.id = any(${imagesOf('j')})))
          order by coalesce(nullif(a.sha256, 'unreadable'), a.id), a.created_at desc, a.id) u
        order by created_at desc, id limit $2`,
      [g.session.user.id, UPLOADS_LIMIT, params.get('storeId') || null, isUploadSlot(params.get('slot')) ? params.get('slot') : null, g.workspaceId],
    );
    return Response.json({ assets: rows });
  }
  if (!Object.hasOwn(RECENT, key)) return Response.json({ error: `?recent= must be one of ${[...Object.keys(RECENT), 'uploads'].join(', ')}` }, { status: 400 });
  const recent = RECENT[key]!;
  const { rows } = await pool.query(
    `select id, filename from (
       select distinct on (a.id) a.id, a.filename, j.created_at from jobs j join assets a on a.id = j.input_asset_ids[$2]
        where j.user_id = $1 and j.workspace_id = $4 and j.feature = $3 and coalesce(j.params->>'format', '') in ('', 'review') and j.deleted_at is null
          and a.owner_id = $1 and a.workspace_id = $4 and a.deleted_at is null
        order by a.id, j.created_at desc) p
     order by created_at desc limit 12`,
    [g.session.user.id, recent.at, recent.feature, g.workspaceId],
  );
  return Response.json({ assets: rows });
}

export async function POST(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const form = await readUploadForm(request);
  if (form === 'too-large') return Response.json({ error: 'the upload is too large' }, { status: 413 });
  const files = (form?.getAll('file') ?? []).filter((f): f is File => typeof f !== 'string');
  if (files.length === 0 || files.length > MAX_FILES) {
    return Response.json({ error: `send 1 to ${MAX_FILES} files in the "file" field` }, { status: 400 });
  }
  // shortcut: counted before the files are stored, so parallel requests can each pass; lock per member around count and insert if that is ever abused.
  // One limit per member across workspaces, as the caps are.
  const { n } = (await pool.query(`select count(*)::int as n from assets where owner_id = $1 and kind = 'input' and created_at > now() - interval '1 hour'`, [g.session.user.id])).rows[0];
  if (n + files.length > UPLOAD_HOURLY_LIMIT) return Response.json({ error: `Mỗi giờ chỉ tải lên được tối đa ${UPLOAD_HOURLY_LIMIT} tệp; hãy thử lại sau.` }, { status: 429 });
  const storeId = form?.get('storeId') || null;
  if (storeId !== null && (typeof storeId !== 'string' || (await pool.query('select 1 from stores where id = $1 and workspace_id = $2 and not hidden', [storeId, g.workspaceId])).rowCount === 0)) {
    return Response.json({ error: 'the store does not exist or is hidden' }, { status: 400 });
  }
  const checked: { id: string; file: File; bytes: Uint8Array; mime: string; durationMs: number | null }[] = [];
  for (const file of files) {
    if (file.size > MAX_VIDEO_BYTES) return Response.json({ error: `${file.name} is larger than 20 MB` }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const video = sniffVideo(bytes);
    if (video) {
      const durationMs = mp4DurationMs(bytes);
      if (!durationMs) return Response.json({ error: `${file.name} has no readable length` }, { status: 415 });
      checked.push({ id: crypto.randomUUID(), file, bytes, mime: video, durationMs });
      continue;
    }
    const audio = sniffAudio(bytes);
    if (audio) {
      if (file.size > MAX_AUDIO_BYTES) return Response.json({ error: `${file.name} is larger than 15 MB` }, { status: 413 });
      const durationMs = audioDurationMs(bytes, audio);
      if (!durationMs) return Response.json({ error: `${file.name} has no readable length` }, { status: 415 });
      checked.push({ id: crypto.randomUUID(), file, bytes, mime: audio, durationMs });
      continue;
    }
    if (file.size > MAX_BYTES) return Response.json({ error: `${file.name} is larger than 10 MB` }, { status: 413 });
    const mime = sniffImage(bytes);
    if (!mime) return Response.json({ error: `${file.name} is not a JPEG, PNG or WebP image, an MP4 or MOV video, or an MP3 or WAV clip` }, { status: 415 });
    checked.push({ id: crypto.randomUUID(), file, bytes, mime, durationMs: null });
  }
  const slotField = form?.get('slot');
  const slot = isUploadSlot(slotField) ? slotField : null;
  const hashes = checked.map((c) => createHash('sha256').update(c.bytes).digest('hex'));
  // ERP actors share one connection in its private workspace. A duplicate upload
  // must still get its own asset ID so the ERP can assign one owner to that ID.
  const isolated = g.workspaceId === ERP_PERSONAL_WORKSPACE;
  const kept = isolated ? new Map<string, never>() : await keptInputs(pool, g.session.user.id, g.workspaceId, [...new Set(hashes)], slot, storeId);
  // Only the first of the new files with one hash is stored; a repeat in the same upload and a file the caller already has return that one.
  const fresh = checked.map((c, i) => ({ ...c, sha256: hashes[i]! })).filter((c, i) => !kept.has(c.sha256) && hashes.indexOf(c.sha256) === i);
  const rows = fresh.map(({ id, file, bytes, mime, durationMs, sha256 }) => ({
    id,
    ownerId: g.session.user.id,
    workspaceId: g.workspaceId,
    kind: 'input' as const,
    s3Key: `assets/${id}`,
    filename: shortName(file.name || 'upload'),
    mime,
    bytes: bytes.length,
    durationMs,
    storeId,
    sha256,
    slot,
  }));
  const puts = await Promise.allSettled(fresh.map(({ id, bytes, mime }) => putObject(`assets/${id}`, bytes, mime)));
  try {
    const failed = puts.find((p): p is PromiseRejectedResult => p.status === 'rejected');
    if (failed) throw failed.reason;
    await insertAssets(db, rows);
  } catch (e) {
    // No row points at these objects, so remove them rather than leave orphans.
    await Promise.allSettled(rows.map((r) => deleteObject(r.s3Key)));
    throw e;
  }
  const stored = new Map(rows.map((r) => [r.sha256, { id: r.id, filename: r.filename, mime: r.mime, bytes: r.bytes, durationMs: r.durationMs }]));
  return Response.json({ assets: hashes.map((h) => kept.get(h) ?? stored.get(h)!) }, { status: 201 });
}
