import { COMPANY_WORKSPACE_ID, ERP_PERSONAL_WORKSPACE, FEATURES, IMAGE_RATIOS } from '@cvs/db';
import { itemLabel, JOB_APPS } from '@/lib/apps';
import { pool } from '@/lib/auth';
import { downloadName, EXAMPLE_ORDER, extensionOf, ICT_DAY, LIBRARY_LISTED, LIVE_CLIP, OWN_PROMPT, SHAPE, SHAPE_JOIN } from '@/lib/clips';
import { GALLERY_SAMPLES } from '@/lib/examples';
import { BOARD_ID } from '@/lib/library-boards';
import { qcView } from '@/lib/qc';
import { jobIds } from '@/lib/job-ids';
import { guard } from '@/lib/session';

const PAGE = 24;
/** The words are matched in these texts: the model name, the creator's own prompt, a brief (Marketing keeps one too) and the store name. */
const SEARCHED = ['m.label', OWN_PROMPT, `j.params->>'brief'`, 's.name'];
const bad = (error: string) => Response.json({ error }, { status: 400 });

/** The `kind` filters of the Library, as SQL over the job `j` and its output asset `o`: the media type, one feature, or every app feature. */
const APP_FEATURES = FEATURES.filter((f) => !['video', 'marketing', 'try_on', 'image'].includes(f)).map((f) => `'${f}'`).join(', ');
const KINDS: Record<string, string> = {
  all: 'true',
  images: `o.mime like 'image/%'`,
  videos: `o.mime like 'video/%'`,
  try_on: `j.feature = 'try_on'`,
  image: `j.feature = 'image'`,
  video: `j.feature = 'video'`,
  marketing: `j.feature = 'marketing'`,
  // The Marketing Studio formats, as the reference Library splits them: a job of a format other than UGC carries it as params.format.
  marketing_ugc: `j.feature = 'marketing' and j.params->>'format' is null`,
  marketing_advanced: `j.feature = 'marketing' and j.params->>'format' = 'advanced'`,
  marketing_unboxing: `j.feature = 'marketing' and j.params->>'format' = 'unboxing'`,
  marketing_review: `j.feature = 'marketing' and j.params->>'format' = 'review'`,
  apps: `j.feature in (${APP_FEATURES})`,
  // One app: its feature is the kind.
  ...Object.fromEntries(JOB_APPS.map((a) => [a.feature, `j.feature = '${a.feature}'`])),
};
/** The `verdict` filters, as SQL over the item's mark `v`: unmarked, any Pass (a featured one too), featured only, or Fail. */
const VERDICTS: Record<string, string> = {
  none: 'v.job_id is null',
  pass: `v.verdict = 'pass'`,
  featured: 'v.featured is true',
  fail: `v.verdict = 'fail'`,
};

/**
 * The Library: every user's live clips and images, newest first. Filters: `creator` (a user id), `date` (YYYY-MM-DD, Asia/Ho_Chi_Minh), `ratio` (the real shape of the output, one of the `ratios` listed; an unknown value is ignored), `store` (a store id from the `stores` listed, or `none` for items with no store; the id of a closed store matches nothing unless the caller is an Admin) and
 * `kind` (`all` by default, `images`, `videos`, one feature of `try_on`, `image`, `video`, `marketing` (or one of its formats, `marketing_ugc`, `marketing_advanced`, `marketing_unboxing` and `marketing_review`), or `apps` for every app feature, or the feature of one app such as `background_changer`),
 * `verdict` (`none` for unmarked items, `pass`, `featured` or `fail`), `favorites=1` (only the caller's favourites), `board` (the id of one of the caller's own boards, app/api/library/boards: only its items; another member's board lists nothing), `example=1` (only the results an Admin put on an Examples tab; with the `kind` of one such tab, in its order unless `sort=oldest`), `suggested=1` (only the featured results of a page with an Examples tab that are not on it yet), `system=1` (an Admin's only: also the results of system accounts, which the list, its counts and filters otherwise leave out unless on an Examples tab, LIBRARY_LISTED), `system=0` (for anyone: no result of a system account at all, not even one on an Examples tab), `q` (words in the model name, the creator's own prompt or the brief, or the store name, ignoring case and diacritics, up to 200 characters) and `sort` (`newest`, the default, or `oldest`); `offset` pages by 24; `id` (one job id) keeps only that item, for a link that opens it beyond the first page. `favorite` says whether the caller marked an item, `boardIds` which of the caller's own boards hold it, `example` whether it is on its page's Examples tab, `creator.system` whether a system account made it (false unless `system=1` is honoured) and `productType` the product an Admin tagged it with there (lib/product-types.ts; else null). Each item has its `feature` and `mediaType` (`video` or `image`, from the output asset); `videoAssetId` is the output asset
 * either way, and an image item has `durationSec` 0 and its `resolution`; `lengthSec` is a video's own length once recorded (else null), `durationSec` the length asked. `creators`, `stores` (the stores that have a live item) and `ratios` fill the creator, store and ratio filters; `storeName` is the item's store (null for none, or a closed store the caller may not see). `ratio` is the output's real shape. `unmarked` counts the live items the caller may mark (their own, or all for an Admin) that have no mark yet. `costUsd` is the job's ledger total, provisional while `costFinal` is false.
 */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const q = new URL(request.url).searchParams;
  let ids: string[] | null;
  try {
    ids = jobIds(q);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return bad(error.message);
  }
  const creator = q.get('creator');
  const store = q.get('store') || null;
  const date = q.get('date');
  const days = q.get('days');
  const ratioParam = q.get('ratio');
  const ratio = (IMAGE_RATIOS as readonly string[]).includes(ratioParam ?? '') ? ratioParam : null;
  const kind = q.get('kind') ?? 'all';
  const favorites = q.get('favorites');
  const board = q.get('board');
  const example = q.get('example');
  const suggested = q.get('suggested');
  const system = q.get('system');
  const verdict = q.get('verdict');
  const sort = q.get('sort') ?? 'newest';
  const text = q.get('q')?.trim() || null;
  const id = q.get('id');
  const since = q.get('since');
  const offset = Number(q.get('offset') ?? 0);
  const day = date === null ? null : new Date(`${date}T00:00:00Z`);
  if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(day!.getTime()) || day!.toISOString().slice(0, 10) !== date)) return bad('date must be a valid YYYY-MM-DD');
  if (days !== null && !['1', '7', '30'].includes(days)) return bad('days must be 1, 7 or 30');
  if (!Object.hasOwn(KINDS, kind)) return bad(`kind must be one of ${Object.keys(KINDS).join(', ')}`);
  if (verdict !== null && !Object.hasOwn(VERDICTS, verdict)) return bad(`verdict must be one of ${Object.keys(VERDICTS).join(', ')}`);
  if (!Number.isInteger(offset) || offset < 0) return bad('offset must be a whole number from 0');
  if (favorites !== null && favorites !== '1') return bad('favorites must be 1 when given');
  if (board !== null && !BOARD_ID.test(board)) return bad('board must be a board id');
  if (example !== null && example !== '1') return bad('example must be 1 when given');
  if (suggested !== null && suggested !== '1') return bad('suggested must be 1 when given');
  if (system !== null && system !== '1' && system !== '0') return bad('system must be 1 or 0 when given');
  if (sort !== 'newest' && sort !== 'oldest') return bad('sort must be newest or oldest');
  if (text !== null && text.length > 200) return bad('q must be at most 200 characters');
  if (id !== null && (id === '' || id.length > 100)) return bad('id must be a job id');
  // Postgres gets the time as JS read it, so a day JS rolls over (Feb 30) is not a 500.
  const sinceAt = since === null ? null : new Date(since);
  if (sinceAt !== null && (!/^\d{4}-\d{2}-\d{2}T/.test(since!) || Number.isNaN(sinceAt.getTime()) || sinceAt.getUTCFullYear() < 2000)) return bad('since must be an ISO date and time');
  const me = g.session.user;
  const company = g.workspaceId === COMPANY_WORKSPACE_ID || g.workspaceId === ERP_PERSONAL_WORKSPACE;
  // A member who sends system=1 still gets the list everyone gets.
  const showSystem = system === '1' && me.role === 'admin';
  // system=0 (the ERP bridge for its members, 09/12/2026): no system account's result at all, not even one on an Examples tab.
  const hideSystem = system === '0';
  const listed = (p: string) =>
    hideSystem ? `(not exists (select 1 from users su where su.id = j.user_id and su.system) and ${p}::boolean is not null)` : `(${LIBRARY_LISTED} or ${p}::boolean)`;

  const [clips, creators, stores, shapes, unmarked] = await Promise.all([
    pool.query(
      `select j.id, j.user_id, u.name as creator_name, u.system as creator_system, j.created_at, ${ICT_DAY} as day, j.model, m.label as model_label, ${SHAPE} as shape, j.duration_s, o.duration_ms as output_ms, j.is_mock, j.feature, j.params, j.qc, o.mime as output_mime, o.filename as output_filename,
              j.output_asset_id, j.poster_asset_id, j.store_id, case when not s.hidden or $12::boolean then s.name end as store_name, coalesce(c.usd, 0)::numeric(12, 4)::text as cost_usd, coalesce(c.is_final, false) as cost_final, v.verdict, v.fault, v.featured, v.marked_by, ${OWN_PROMPT} as prompt,
              exists (select 1 from favorites f where f.job_id = j.id and f.user_id = $6) as favorite,
              array(select bi.board_id from library_board_items bi join library_boards b on b.id = bi.board_id where bi.job_id = j.id and b.user_id = $6 and b.workspace_id = $15) as board_ids,
              e.job_id is not null as example, e.product_type
         from jobs j
         join users u on u.id = j.user_id
         join model_configs m on m.id = j.model
         join assets o on o.id = j.output_asset_id
         ${SHAPE_JOIN}
         left join stores s on s.id = j.store_id
         left join job_costs c on c.job_id = j.id
         left join verdicts v on v.job_id = j.id
         left join examples e on e.job_id = j.id
        where j.workspace_id = $15 and ${LIVE_CLIP} and ${listed('$16')}
          and ($1::text is null or j.user_id = $1)
          and ($11::text is null or case when $11 = 'none' then j.store_id is null else j.store_id = $11 and (not s.hidden or $12::boolean) end)
          and ($2::date is null or (j.created_at at time zone 'Asia/Ho_Chi_Minh')::date = $2::date)
          and ($9::int is null or (j.created_at at time zone 'Asia/Ho_Chi_Minh')::date > (now() at time zone 'Asia/Ho_Chi_Minh')::date - $9::int)
          and ($3::text is null or ${SHAPE} = $3)
          and ${KINDS[kind]}
          and ${verdict === null ? 'true' : VERDICTS[verdict]}
          and ($7::boolean is not true or exists (select 1 from favorites f where f.job_id = j.id and f.user_id = $6))
          and ($17::text is null or exists (select 1 from library_board_items bi join library_boards b on b.id = bi.board_id where bi.job_id = j.id and b.id = $17 and b.user_id = $6 and b.workspace_id = $15))
          and ($10::boolean is not true or e.job_id is not null)
          and ($13::boolean is not true or (e.job_id is null and v.featured is true and j.feature = any($14::text[])))
          and ($18::text is null or j.id = $18)
          and ($20::text[] is null or j.id = any($20::text[]))
          and ($19::timestamptz is null or coalesce(j.finished_at, j.created_at) > $19)
          and ($8::text is null or ${SEARCHED.map((c) => `unaccent(${c}) ilike unaccent($8)`).join(' or ')})
        order by ${example === '1' && sort === 'newest' && Object.hasOwn(GALLERY_SAMPLES, kind) ? EXAMPLE_ORDER : `j.created_at ${sort === 'oldest' ? 'asc' : 'desc'}, j.id ${sort === 'oldest' ? 'asc' : 'desc'}`} limit $4 offset $5`,
      // The words match literally: LIKE's own wildcards and escape are escaped.
      [creator, date, ratio, PAGE + 1, offset, me.id, favorites === '1', text === null ? null : `%${text.replace(/[\\%_]/g, '\\$&')}%`, days === null ? null : Number(days), example === '1', store, me.role === 'admin', suggested === '1', Object.keys(GALLERY_SAMPLES), g.workspaceId, showSystem, board, id, sinceAt?.toISOString() ?? null, ids],
    ),
    pool.query(`select distinct u.id, u.name from jobs j join users u on u.id = j.user_id where j.workspace_id = $1 and ${LIVE_CLIP} and ${listed('$2')} and ($3::text[] is null or j.id = any($3::text[])) order by u.name, u.id`, [g.workspaceId, showSystem, ids]),
    // A closed store is the Admin's to see, as in the store picker.
    pool.query(
      `select s.id, s.name from stores s where s.workspace_id = $2 and (not s.hidden or $1::boolean) and exists (select 1 from jobs j where j.store_id = s.id and j.workspace_id = $2 and ${LIVE_CLIP} and ${listed('$3')} and ($4::text[] is null or j.id = any($4::text[]))) order by s.name, s.id`,
      [me.role === 'admin', g.workspaceId, showSystem, ids],
    ),
    pool.query(`select distinct ${SHAPE} as shape from jobs j join assets o on o.id = j.output_asset_id ${SHAPE_JOIN} where j.workspace_id = $1 and ${LIVE_CLIP} and ${listed('$2')} and ($3::text[] is null or j.id = any($3::text[]))`, [g.workspaceId, showSystem, ids]),
    pool.query(`select count(*)::int as n from jobs j where j.workspace_id = $3 and ${LIVE_CLIP} and ${listed('$4')} and ($5::text[] is null or j.id = any($5::text[])) and ($1::boolean or j.user_id = $2) and not exists (select 1 from verdicts v where v.job_id = j.id)`, [
      me.role === 'admin',
      me.id,
      g.workspaceId,
      showSystem,
      ids,
    ]),
  ]);
  return Response.json({
    hasMore: clips.rows.length > PAGE,
    isAdmin: me.role === 'admin',
    creators: creators.rows,
    stores: stores.rows,
    ratios: (IMAGE_RATIOS as readonly string[]).filter((r) => shapes.rows.some((x) => x.shape === r)),
    unmarked: unmarked.rows[0].n,
    clips: clips.rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      creator: { id: r.user_id, name: r.creator_name, system: showSystem && r.creator_system },
      createdAt: r.created_at,
      modelId: r.model,
      modelLabel: r.model_label,
      ratio: r.shape,
      durationSec: r.duration_s, // the length asked: the detail's how-it-was-made row
      lengthSec: r.output_ms === null ? null : Math.round(r.output_ms / 100) / 10, // the clip's own length (to 0.1 s) once the worker recorded it, for the card
      feature: r.feature,
      mediaType: r.output_mime.startsWith('image/') ? 'image' : 'video',
      resolution: r.params.resolution ?? null,
      isMock: r.is_mock,
      videoAssetId: r.output_asset_id,
      posterAssetId: r.poster_asset_id,
      storeId: r.store_id,
      storeName: r.store_name,
      // What the company paid is its own figure (docs/WORKSPACES.md §3): another workspace gets null.
      costUsd: company ? r.cost_usd : null,
      costFinal: r.cost_final,
      qc: qcView({ status: 'succeeded', feature: r.feature, qc: r.qc }), // every Library clip succeeded (LIVE_CLIP)
      verdict: r.verdict ? { verdict: r.verdict, fault: r.fault, featured: r.featured, markedBy: r.marked_by } : null,
      favorite: r.favorite,
      boardIds: r.board_ids,
      example: r.example,
      productType: r.product_type,
      prompt: r.prompt,
      canEdit: r.user_id === me.id || me.role === 'admin',
      mine: r.user_id === me.id,
      downloadName: downloadName(r.day, r.creator_name, r.id, r.output_mime.startsWith('image/') ? extensionOf(r.output_filename) : 'mp4', itemLabel(r.params)),
    })),
  }, ids === null ? undefined : { headers: { 'X-CVS-Job-Filter': '1', 'Cache-Control': 'private, no-store' } });
}
