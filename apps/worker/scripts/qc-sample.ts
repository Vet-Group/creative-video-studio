// Calibration of the product check (plan S3) before CVS_QC_FEATURES lists a feature: runs the real checker on recent company results and on every job with a
// Pass/Fail verdict, and writes qc-sample.json plus one contact sheet per feature (product | result | verdict) into --out. Read-only: SELECTs and S3 GETs, no
// DB or ledger write; the fal calls stop once their summed usage.cost reaches --max-usd (the fal invoice carries it, invoice_diff reconciles it).
// cd <repo>/apps/worker && node --import tsx scripts/qc-sample.ts [--dry-run] [--max-usd 2] [--per 30] [--out <dir>] [--core <file>]   (reads <repo>/.env like the worker)
// --core takes the checker (createFalChecker, PaidQcError) from that file, e.g. a single-file bundle of a newer packages/core/src/qc.ts, leaving the deployed one alone.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { QC_FEATURES, type JobQc, type QcFeature } from '@cvs/core/qc';
import { COMPANY_WORKSPACE_ID } from '@cvs/db';
import { createPool, databaseUrl } from '@cvs/db/client';
import sharp from 'sharp';
import { qcTarget } from '../src/qc';
import { getObject } from '../src/storage';

/** What a verdict says of the product: `bad` is a Fail for a product change (the check should catch it), `good` a Pass (a flag on it is a false flag). */
export type Truth = 'bad' | 'good' | null;
const PRODUCT_FAULTS = ['print_changed', 'off_colour', 'deformed'];
export const truthOf = (verdict: string | null, fault: string | null): Truth =>
  verdict === 'pass' ? 'good' : verdict === 'fail' && PRODUCT_FAULTS.includes(fault ?? '') ? 'bad' : null;

export interface Pick {
  jobId: string;
  feature: QcFeature;
  truth: Truth;
  fault: string | null;
  outputAssetId: string;
}

/** Every labelled job (a Fail for another fault is neither, so left out), then per feature the first `per` unlabelled ones, newest first as given. */
export function pickJobs(labelled: Pick[], recent: Pick[], per: number): Pick[] {
  const seen = new Set<string>();
  const out: Pick[] = [];
  const count = new Map<string, number>();
  for (const p of [...labelled.filter((l) => l.truth), ...recent.map((r) => ({ ...r, truth: null }))]) {
    if (seen.has(p.jobId) || (!p.truth && (count.get(p.feature) ?? 0) >= per)) continue;
    out.push(p);
    seen.add(p.jobId);
    if (!p.truth) count.set(p.feature, (count.get(p.feature) ?? 0) + 1);
  }
  return out;
}

/** The jobs to check, read from the database: the company's succeeded real results the worker would check (qcTarget), labelled ones and the newest unlabelled ones. */
export async function loadPicks(pool: Parameters<typeof qcTarget>[0], per: number) {
  const scope = `j.status = 'succeeded' and j.workspace_id = $2 and not j.is_mock and j.output_asset_id is not null and j.feature = any($1)`;
  const labelled: Pick[] = (
    await pool.query(
      `select j.id, j.feature, v.verdict, v.fault, coalesce(v.output_asset_id, j.output_asset_id) as output from verdicts v join jobs j on j.id = v.job_id where ${scope} order by j.created_at desc`,
      [QC_FEATURES, COMPANY_WORKSPACE_ID],
    )
  ).rows.map((r) => ({ jobId: r.id, feature: r.feature, truth: truthOf(r.verdict, r.fault), fault: r.fault, outputAssetId: r.output }));
  // More candidates than needed: qcTarget drops the ones it would not check (a generic image without a shelf photo).
  const recent: Pick[] = (
    await pool.query(
      `select id, feature, output from (select j.id, j.feature, j.output_asset_id as output, row_number() over (partition by j.feature order by j.created_at desc) as n from jobs j
        where ${scope} and not exists (select 1 from verdicts v where v.job_id = j.id)) r where n <= $3 order by feature, n`,
      [QC_FEATURES, COMPANY_WORKSPACE_ID, per * 5],
    )
  ).rows.map((r) => ({ jobId: r.id, feature: r.feature, truth: null, fault: null, outputAssetId: r.output }));
  const opts = { features: [...QC_FEATURES], mock: false };
  const targets = new Map<string, NonNullable<Awaited<ReturnType<typeof qcTarget>>>>();
  for (const p of [...labelled, ...recent]) {
    const t = await qcTarget(pool, p.jobId, opts);
    if (t) targets.set(p.jobId, t);
  }
  return { picks: pickJobs(labelled.filter((p) => targets.has(p.jobId)), recent.filter((p) => targets.has(p.jobId)), per), targets };
}

export interface Result {
  jobId: string;
  feature: QcFeature;
  truth: Truth;
  status: JobQc['status'] | 'skipped';
  reasons?: string[];
  issues?: JobQc['issues'];
  costUsd: number | null;
  error?: string;
  /** The model's raw answer (its first 400 characters) when it could not be read. */
  answer?: string;
}

/** The cost counted for an answer that reported none, so the cap still holds. */
const UNKNOWN_COST = 0.005;

/**
 * Runs `check` over the items, `concurrency` at a time, and starts no new one once the summed cost reaches `maxUsd`; the calls still in flight then may add at most
 * `concurrency - 1` calls (about a cent) over it. Items not started come back undefined.
 */
export async function runCapped<T, R extends { costUsd: number | null }>(items: T[], check: (t: T) => Promise<R>, maxUsd: number, concurrency = 4) {
  const results: (R | undefined)[] = new Array(items.length).fill(undefined);
  let spent = 0;
  let next = 0;
  let stopped = false;
  const lane = async () => {
    while (next < items.length) {
      if (spent >= maxUsd) {
        stopped = true;
        return;
      }
      const i = next++;
      const r = await check(items[i]!);
      spent += r.costUsd ?? UNKNOWN_COST;
      results[i] = r;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, lane));
  return { results, spentUsd: spent, stopped };
}

/** Per feature: what was checked and flagged, the flags on Pass jobs (known false flags), the flags on unlabelled jobs (to judge by eye), and the catch rate on known-bad. */
export function summarize(rows: Result[]) {
  return QC_FEATURES.map((feature) => {
    const of = rows.filter((r) => r.feature === feature);
    const checked = of.filter((r) => r.status === 'ok' || r.status === 'flagged');
    const flagged = (t: Truth) => checked.filter((r) => r.truth === t && r.status === 'flagged').length;
    const bad = checked.filter((r) => r.truth === 'bad').length;
    return {
      feature,
      checked: checked.length,
      flagged: checked.filter((r) => r.status === 'flagged').length,
      errors: of.filter((r) => r.status === 'error').length,
      skipped: of.filter((r) => r.status === 'skipped').length,
      unlabelled: { checked: checked.filter((r) => r.truth === null).length, flagged: flagged(null) },
      pass: { checked: checked.filter((r) => r.truth === 'good').length, falseFlags: flagged('good') },
      bad: { checked: bad, caught: flagged('bad'), catchRate: bad ? flagged('bad') / bad : null },
    };
  }).filter((s) => s.checked + s.errors + s.skipped > 0);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);

/** An upright JPEG data URL of at most `px` on white. At 768 it is what runQc sends (src/qc.ts `still`, copied so the script also runs on a host deployed before it). */
async function jpegUrl(bytes: Uint8Array, px: number, quality?: number): Promise<string> {
  const jpeg = await sharp(bytes).rotate().resize(px, px, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}
const still = (bytes: Uint8Array) => jpegUrl(bytes, 768);
const thumb = (bytes: Uint8Array) => jpegUrl(bytes, 256, 70);

/** One feature's contact sheet, flags first: the product photo(s), the result, and the verdict next to the label it was given. */
function sheet(feature: string, rows: (Result & { thumbs?: { products: string[]; output: string } })[]): string {
  const order = { flagged: 0, error: 1, ok: 2, pending: 3, skipped: 4 };
  const tr = [...rows]
    .sort((a, b) => order[a.status] - order[b.status])
    .map((r) => {
      const imgs = r.thumbs ? `<td>${r.thumbs.products.map((p) => `<img src="${p}">`).join('')}</td><td><img src="${r.thumbs.output}"></td>` : '<td></td><td></td>';
      const notes = (r.issues ?? []).map((i) => `${i.type}: ${esc(i.note)}`).join('<br>');
      return `<tr class="${r.status}">${imgs}<td><b>${r.status}</b> ${esc((r.reasons ?? []).join(', '))}<br>label: ${r.truth ?? '-'}<br>${notes}${r.error ? `<br>${esc(r.error)}` : ''}${r.answer ? `<br><code>${esc(r.answer)}</code>` : ''}<br><small>${r.jobId} $${r.costUsd ?? '?'}</small></td></tr>`;
    });
  return `<!doctype html><meta charset="utf-8"><title>qc ${feature}</title><style>body{font:13px sans-serif}td{vertical-align:top;padding:4px;border-bottom:1px solid #ccc}img{max-width:256px;margin-right:4px}.flagged{background:#fde8e8}.error{background:#fff4d6}</style><h1>${feature}</h1><table><tr><th>product</th><th>result</th><th>verdict</th></tr>${tr.join('')}</table>`;
}

async function main() {
  const { values } = parseArgs({
    options: { 'dry-run': { type: 'boolean', default: false }, 'max-usd': { type: 'string', default: '2' }, per: { type: 'string', default: '30' }, out: { type: 'string', default: 'qc-sample' }, core: { type: 'string' } },
  });
  const maxUsd = Number(values['max-usd']);
  const per = Number(values.per);
  if (!(maxUsd > 0) || !(per > 0)) throw new Error('--max-usd and --per must be positive numbers');
  try {
    process.loadEnvFile(new URL('../../../.env', import.meta.url));
  } catch {
    // No .env file: the environment has to carry FAL_KEY.
  }
  const pool = createPool(databaseUrl(), 4);
  try {
    const { picks, targets } = await loadPicks(pool, per);
    await mkdir(values.out, { recursive: true });
    const counts = Object.fromEntries(QC_FEATURES.map((f) => [f, { labelled: picks.filter((p) => p.feature === f && p.truth).length, recent: picks.filter((p) => p.feature === f && !p.truth).length }]));
    console.table(counts);
    if (values['dry-run']) {
      await writeFile(join(values.out, 'qc-sample.json'), JSON.stringify({ dryRun: true, picks: picks.map((p) => ({ ...p, products: targets.get(p.jobId)!.products })) }, null, 2));
      console.log(`dry run: ${picks.length} picks written to ${join(values.out, 'qc-sample.json')}; no fal call`);
      return;
    }
    if (!process.env.FAL_KEY) throw new Error('FAL_KEY is not set');
    const core = (await import(values.core ? pathToFileURL(resolve(values.core)).href : '@cvs/core/qc')) as typeof import('@cvs/core/qc');
    const checker = core.createFalChecker({ apiKey: process.env.FAL_KEY });
    const keys = new Map(
      (await pool.query(`select id, s3_key from assets where id = any($1)`, [[...new Set(picks.flatMap((p) => [p.outputAssetId, ...targets.get(p.jobId)!.products]))]])).rows.map((r) => [r.id, r.s3_key as string]),
    );
    const { results, spentUsd, stopped } = await runCapped(
      picks,
      async (p) => {
        const base = { jobId: p.jobId, feature: p.feature, truth: p.truth };
        try {
          const t = targets.get(p.jobId)!;
          const productBytes = await Promise.all(t.products.map((id) => getObject(keys.get(id)!)));
          const outputBytes = await getObject(keys.get(p.outputAssetId)!);
          const thumbs = { products: await Promise.all(productBytes.map(thumb)), output: await thumb(outputBytes) };
          const v = await checker(t.input, await Promise.all(productBytes.map(still)), await still(outputBytes), []);
          return { ...base, status: v.status, reasons: v.reasons, issues: v.issues, costUsd: v.costUsd, thumbs };
        } catch (e) {
          const paid = e instanceof core.PaidQcError ? e : null;
          return { ...base, status: 'error' as const, costUsd: paid ? paid.call.costUsd : 0, error: e instanceof Error ? e.message : String(e), ...(paid && { answer: paid.answer.slice(0, 400) }) };
        }
      },
      maxUsd,
    );
    const rows = picks.map((p, i) => results[i] ?? { jobId: p.jobId, feature: p.feature, truth: p.truth, status: 'skipped' as const, costUsd: null });
    const summary = summarize(rows);
    await writeFile(
      join(values.out, 'qc-sample.json'),
      JSON.stringify({ maxUsd, spentUsd, stoppedByBudget: stopped, summary, results: rows.map(({ thumbs: _, ...r }: Result & { thumbs?: unknown }) => r) }, null, 2),
    );
    for (const s of summary) await writeFile(join(values.out, `contact-${s.feature}.html`), sheet(s.feature, rows.filter((r) => r.feature === s.feature)));
    console.table(summary.map((s) => ({ feature: s.feature, checked: s.checked, flagged: s.flagged, errors: s.errors, skipped: s.skipped, unlabelledFlags: s.unlabelled.flagged, passFalseFlags: s.pass.falseFlags, bad: s.bad.checked, caught: s.bad.caught })));
    console.log(`spent ${spentUsd.toFixed(4)} USD of ${maxUsd}${stopped ? ' (stopped by the cap)' : ''}; wrote ${values.out}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
