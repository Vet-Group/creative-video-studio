// The product check of an image result (packages/core/src/qc.ts): after a checked job settles, one queued check compares the member's product photo(s) with the
// result and writes jobs.qc. Best effort: it never fails, delays or re-bills the job, and its call is booked on the job (bookLlm { qc }).
import { bookLlm, type Queryable, withTransaction } from '@cvs/core/ledger';
import { PaidQcError, QC_FEATURES, QC_TIMEOUT_MS, type QcCall, type QcChecker, type QcFeature, type QcInput } from '@cvs/core/qc';
import { COMPANY_WORKSPACE_ID } from '@cvs/db';
import sharp from 'sharp';
import { getObject } from './storage';
import type { WorkerDeps } from './worker';

/** The features CVS_QC_FEATURES lists (comma separated) that the check knows; empty or unset turns the check off. */
export const qcFeatures = (env = process.env.CVS_QC_FEATURES ?? ''): QcFeature[] =>
  env
    .split(',')
    .map((s) => s.trim())
    .filter((f): f is QcFeature => (QC_FEATURES as readonly string[]).includes(f));

/** The most garments of a Try On the check compares. */
const MAX_GARMENTS = 3;

/**
 * What a job's check compares: its product photo(s) by feature (the listing set's, recolor's, multi-angle's and Background Changer's first input, never the
 * reference scene; the mockup pack's design and its blank if given; Try On's garments; the generic image's first input that is a shelf photo of its workspace; a
 * storyboard still's product photo, never scene 1's still sent after it).
 * Null when the job is not checked: a feature not listed, a workspace other than the company's (launch scope), a mock job unless the checker is the e2e
 * stand-in (`mock`), or no product photo.
 */
export async function qcTarget(pool: WorkerDeps['pool'], jobId: string, o: { features: QcFeature[]; mock: boolean }): Promise<{ input: QcInput; products: string[] } | null> {
  if (o.features.length === 0) return null;
  const j = (
    await pool.query(
      `select j.feature, j.params, j.input_asset_ids, j.is_mock, j.workspace_id,
              case when j.feature = 'image' then (select u.a from unnest(j.input_asset_ids) with ordinality u(a, n)
                where exists (select 1 from products p where p.workspace_id = j.workspace_id and u.a = any(p.asset_ids)) order by u.n limit 1) end as shelf,
              j.feature = 'image' and exists (select 1 from storyboards s where s.image_batch = j.params->>'batch' and s.workspace_id = j.workspace_id
                and s.product_asset_id = j.input_asset_ids[1]) as storyboard
         from jobs j where j.id = $1`,
      [jobId],
    )
  ).rows[0];
  if (!j) return null;
  // A storyboard still (an image job of a board's image batch whose first input is the board's product photo) is checked as `storyboard`, never as `image`.
  const feature = (j.storyboard ? 'storyboard' : j.feature) as QcFeature;
  if (j.workspace_id !== COMPANY_WORKSPACE_ID || !o.features.includes(feature) || (j.is_mock && !o.mock)) return null;
  const inputs = j.input_asset_ids as string[];
  const garments = Number(j.params.garments);
  const products =
    feature === 'image' ? (j.shelf ? [j.shelf as string] : [])
    : feature === 'mockup_pack' ? inputs.slice(0, 2)
    : feature === 'try_on' ? inputs.slice(1, garments > 0 ? 1 + garments : undefined).slice(0, MAX_GARMENTS)
    : inputs.slice(0, 1);
  if (products.length === 0) return null;
  return { input: { feature, params: j.params, ...(feature === 'mockup_pack' && { blank: inputs.length > 1 }) }, products };
}

/** An image as the check sends it: upright, at most 768 px, on white, as a JPEG data URL. */
async function still(bytes: Uint8Array): Promise<string> {
  const jpeg = await sharp(bytes).rotate().resize(768, 768, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg().toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

/**
 * Checks one pending job and writes its verdict (ok or flagged, with the model and cost) together with the call's ledger row. Only a pending check of a succeeded job is
 * written, so nothing here touches the job's status, provider rows or finished_at. A failure or a check that takes over `timeoutMs` writes error; a call that answered
 * is booked either way. A job no longer covered (the list was emptied since) goes back to unchecked.
 */
export async function runQc(
  pool: WorkerDeps['pool'],
  checker: QcChecker | undefined,
  jobId: string,
  o: { features: QcFeature[]; mock: boolean },
  read: (key: string) => Promise<Uint8Array> = getObject,
  timeoutMs = QC_TIMEOUT_MS,
): Promise<void> {
  const job = (
    await pool.query(`select (select s3_key from assets where id = j.output_asset_id) as output_key from jobs j where j.id = $1 and j.status = 'succeeded' and j.qc->>'status' = 'pending'`, [jobId])
  ).rows[0];
  if (!job) return;
  const write = (db: Queryable, qc: Record<string, unknown>) =>
    db.query(`update jobs set qc = qc || $2::jsonb where id = $1 and qc->>'status' = 'pending'`, [jobId, JSON.stringify({ ...qc, checkedAt: new Date().toISOString() })]);
  let timer: NodeJS.Timeout | undefined;
  let paid: QcCall | undefined; // a call that answered, booked even when writing its verdict fails
  try {
    const target = await qcTarget(pool, jobId, o);
    if (!target) {
      await pool.query(`update jobs set qc = null where id = $1 and qc->>'status' = 'pending'`, [jobId]);
      return;
    }
    if (!checker) throw new Error('no product checker: FAL_KEY is not set');
    const keys = (await pool.query(`select id, s3_key, filename from assets where id = any($1)`, [target.products])).rows as { id: string; s3_key: string; filename: string }[];
    const photos = target.products.map((id) => keys.find((k) => k.id === id)).filter((k) => k !== undefined);
    if (photos.length === 0 || !job.output_key) throw new Error('the product photo or the result is gone');
    const products = await Promise.all(photos.map(async (p) => still(await read(p.s3_key))));
    const output = await still(await read(job.output_key));
    // The deadline covers the call only, not the image reads above.
    const check = checker(target.input, products, output, photos.map((p) => p.filename));
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => {
      // An answer after the deadline was billed all the same: booked when it comes (bookLlm keeps one row per job).
      check.then((v) => bookLlm(pool, { qc: jobId }, v), (e) => (e instanceof PaidQcError ? bookLlm(pool, { qc: jobId }, e.call) : undefined)).catch((err) => console.error(`worker: qc ${jobId}: could not book a late answer:`, err));
      reject(new Error(`no verdict within ${timeoutMs} ms`));
    }, timeoutMs)));
    const v = await Promise.race([check, late]);
    paid = v;
    await withTransaction(pool, async (tx) => {
      await write(tx, { status: v.status, ...(v.reasons && { reasons: v.reasons }), issues: v.issues, model: v.model, costUsd: v.costUsd });
      await bookLlm(tx, { qc: jobId }, v);
    });
  } catch (e) {
    const call = e instanceof PaidQcError ? e.call : paid;
    await write(pool, { status: 'error', ...(call && { model: call.model, costUsd: call.costUsd }) });
    // The call that answered was billed all the same; a booking that fails is logged, and the monthly invoice (invoice_diff) carries it.
    if (call) await bookLlm(pool, { qc: jobId }, call).catch((err) => console.error(`worker: qc ${jobId}: could not book ${call.costUsd} USD:`, err));
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The e2e worker's stand-in (CVS_FAKE_QC=1, never with a fal key): flags a job whose product photo's file name contains "qc-flag", passes any other; no network, no cost. */
export const fakeChecker: QcChecker = async (_input, _products, _output, names) =>
  names.some((n) => n.includes('qc-flag'))
    ? { status: 'flagged', reasons: ['print_changed'], issues: [{ type: 'print', note: 'fake flag' }], costUsd: 0, provider: 'mock', model: 'fake' }
    : { status: 'ok', issues: [], costUsd: 0, provider: 'mock', model: 'fake' };
