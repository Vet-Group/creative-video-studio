import { crc32 } from 'node:zlib';
import { COMPANY_WORKSPACE_ID } from '@cvs/db';
import { itemLabel } from '@/lib/apps';
import { pool } from '@/lib/auth';
import { downloadName, extensionOf, ICT_DAY, LIBRARY_LISTED, LIVE_CLIP, OWN_PROMPT, SHAPE, SHAPE_JOIN } from '@/lib/clips';
import { toCsv } from '@/lib/csv';
import { signDownloadToken, verifyDownloadToken } from '@/lib/download-token';
import { guard } from '@/lib/session';
import { getObject } from '@/lib/storage';
import { uniqueName, ZIP32_LIMIT, type ZipEntry, zipStream } from '@/lib/zip';
import { readJson } from '@/lib/assets';

const MAX_IDS = 50;
// An entry's headers (local, data descriptor, central) with a name of up to ~180 characters; 22 is the end record.
const ENTRY_OVERHEAD = 512;
// Room kept in the 4 GiB check for prompts.csv: its entry headers plus the prompts of 50 items.
const CSV_RESERVE = ENTRY_OVERHEAD + 2 ** 20;
const CSV_HEADER = ['Tệp', 'Loại', 'Mô hình', 'Tỉ lệ', 'Thời lượng hoặc độ phân giải', 'Prompt', 'Người tạo', 'Cửa hàng', 'Ngày tạo', 'Chi phí (USD)'];
// A worker-made filename's extension, or `bin`: no path separator reaches the zip entry name.
const safeExtension = (filename: string): string => (/^[a-z0-9]{1,5}$/i.test(extensionOf(filename)) ? extensionOf(filename) : 'bin');
const bad = (error: string) => Response.json({ error }, { status: 400 });

/** The Library items of workspace `workspaceId` to zip, in the order given: 403 unless every id is a live clip there that the caller can list (the Library's own,
 * their History's or, for an Admin, a system account's; deleted, failed, purged, unknown ids and ids of another workspace refuse the whole request), 413 at 4 GiB or more. */
async function items(ids: string[], workspaceId: string, me: { id: string; role?: string | null }) {
  const { rows } = await pool.query(
    `select j.id, ${ICT_DAY} as day, u.name, j.params, o.s3_key, o.bytes, o.mime, o.filename, m.label as model_label, ${SHAPE} as shape, j.duration_s, o.duration_ms,
            ${OWN_PROMPT} as prompt, j.params->>'brief' as brief, to_char(j.created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as created,
            case when not s.hidden or $4::boolean then s.name end as store_name, coalesce(c.usd, 0)::numeric(12, 4)::text as cost_usd
       from jobs j join users u on u.id = j.user_id join assets o on o.id = j.output_asset_id ${SHAPE_JOIN}
       left join model_configs m on m.id = j.model left join stores s on s.id = j.store_id left join job_costs c on c.job_id = j.id
      where j.id = any($1::text[]) and j.workspace_id = $2 and ${LIVE_CLIP} and (${LIBRARY_LISTED} or j.user_id = $3 or $4::boolean) and o.deleted_at is null`,
    [ids, workspaceId, me.id, me.role === 'admin'],
  );
  if (rows.length !== ids.length) return { error: Response.json({ error: 'one or more items cannot be downloaded' }, { status: 403 }) };
  if (rows.reduce((sum, r) => sum + Number(r.bytes) + ENTRY_OVERHEAD, 22 + CSV_RESERVE) >= ZIP32_LIMIT) return { error: Response.json({ error: 'the items add up to 4 GiB or more; pick fewer' }, { status: 413 }) };
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  return { rows: ids.map((id) => byId.get(id)!) };
}

/** `{ ids }`: 1 to 50 distinct job ids of Library items. Answers with a download URL whose token is bound to the caller and the exact list, good for 5 minutes. */
export async function POST(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const body = (await readJson(request)) as { ids?: unknown } | null;
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_IDS) return bad(`ids must list 1 to ${MAX_IDS} items`);
  if (!ids.every((id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id))) return bad('each id must be a job id');
  if (new Set(ids).size !== ids.length) return bad('ids must not repeat');
  const found = await items(ids, g.workspaceId, g.session.user);
  if (found.error) return found.error;
  const list = ids.join(',');
  return Response.json({ downloadUrl: `/api/library/zip?ids=${list}&t=${signDownloadToken(`zip:${list}`, g.session.user.id)}` });
}

/** The zip itself, behind the token from POST; visibility is checked again. Entries are named as the Library names a download (a batch item's breed, view and so on included), with `-2` and so on on a clash. */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const q = new URL(request.url).searchParams;
  const list = q.get('ids') ?? '';
  const token = q.get('t');
  if (!token || !verifyDownloadToken(token, `zip:${list}`, g.session.user.id)) return Response.json({ error: 'the download link is invalid or expired' }, { status: 403 });
  const found = await items(list.split(','), g.workspaceId, g.session.user);
  if (found.error) return found.error;
  const taken = new Set<string>();
  const company = g.workspaceId === COMPANY_WORKSPACE_ID;
  const csv: (string | null)[][] = [CSV_HEADER];
  const entries: ZipEntry[] = found.rows.map((r) => {
    const image = r.mime.startsWith('image/');
    const name = uniqueName(taken, downloadName(r.day, r.name, r.id, image ? safeExtension(r.filename) : 'mp4', itemLabel(r.params)));
    // The prompt is the Library detail's Mô tả: the creator's own words, else a brief. What the Library list hides stays hidden: a closed store's name (from non-Admins) and the cost outside the company workspace.
    const length = r.duration_ms === null ? r.duration_s : Math.round(r.duration_ms / 100) / 10;
    csv.push([name, image ? 'ảnh' : 'video', r.model_label, r.shape, image ? (r.params.resolution ?? '') : length == null ? '' : `${length}s`, (r.prompt ?? r.brief ?? '').replaceAll('**', ''), r.name, r.store_name, r.created, company ? r.cost_usd : null]);
    return { name, bytes: Number(r.bytes), open: () => getObject(r.s3_key) };
  });
  const sheet = new TextEncoder().encode(toCsv(csv));
  entries.push({ name: 'prompts.csv', bytes: sheet.length, open: async () => new Blob([sheet]).stream() });
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()).replaceAll('-', '');
  return new Response(zipStream(entries, new Date(), crc32), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="cvs-${day}-${found.rows.length}.zip"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
