// The only code that writes cost_entries and the job status that goes with it (plan M.2, ARCHITECTURE "Cost ledger").
// Every function locks the job row (FOR UPDATE) and checks its status in the same transaction as the status change, so two
// reconcile loops cannot book a job twice. Money is summed in whole 1/10000 USD, never as floats. A mock job books 0 USD.
// Plain SQL over a structural pg interface keeps this package free of database dependencies.
import { audit } from './audit';

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

/** A pg.Pool, as far as the ledger needs it. */
export interface LedgerPool extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
}

export type SharedKind = 'bakeoff' | 'manual_adjustment';
type JobCostKind = 'estimate' | 'actual_adjustment' | 'release' | 'late_bill' | 'store_reassign';

interface JobRow {
  id: string;
  status: string;
  workspace_id: string;
  user_id: string;
  team_id: string;
  store_id: string | null;
  provider: string;
  model: string;
  is_mock: boolean;
  /** The job has been timed out or lost for 24 hours. */
  stale: boolean;
  /** ICT month 'YYYY-MM' and date 'YYYY-MM-DD' of the job's Run. */
  month: string;
  day: string;
  /** The agent connection the job was created through (its rows count toward that connection's month spend), or null. */
  api_token_id: string | null;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const units = (usd: string | number): number => {
  const n = Math.round(Number(usd) * 10_000);
  if (!Number.isFinite(n)) throw new Error(`not an amount: ${usd}`);
  return n;
};
const fmt = (u: number): string => (u / 10_000).toFixed(4);

/** Runs `fn` in one transaction on its own connection. */
export async function withTransaction<T>(pool: LedgerPool, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

async function lockJob(tx: Queryable, jobId: string, workspaceId?: string): Promise<JobRow> {
  const { rows } = await tx.query(
    `select id, status, workspace_id, user_id, team_id, store_id, provider, model, is_mock, api_token_id,
            coalesce(finished_at <= now() - interval '24 hours', false) as stale,
            to_char(created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM') as month,
            (created_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day
       from jobs where id = $1 and ($2::text is null or workspace_id = $2) for update`,
    [jobId, workspaceId ?? null],
  );
  if (!rows[0] && workspaceId !== undefined) throw new StoreAssignmentError('job_not_found');
  if (!rows[0]) throw new Error(`job ${jobId} does not exist`);
  return rows[0];
}

/** The job's provider rows so far: their sum and the sum of the estimate, in 1/10000 USD, how many there are, and whether one closes the job.
 * The job's llm row (its Enhance) is billed apart from the provider's run, so settling never absorbs or releases it. */
async function balance(tx: Queryable, jobId: string): Promise<{ total: number; estimate: number; rows: number; final: boolean }> {
  const { rows } = await tx.query(
    `select coalesce(sum(usd), 0)::text as total, coalesce(sum(usd) filter (where kind = 'estimate'), 0)::text as estimate,
            count(*)::int as rows, coalesce(bool_or(is_final), false) as final
       from cost_entries where job_id = $1 and kind <> 'llm'`,
    [jobId],
  );
  return { total: units(rows[0].total), estimate: units(rows[0].estimate), rows: rows[0].rows, final: rows[0].final };
}

async function append(tx: Queryable, job: JobRow, row: { kind: JobCostKind; usd: number; isFinal: boolean; storeId?: string | null }): Promise<void> {
  await tx.query(
    `insert into cost_entries (kind, usd, month, day, user_id, team_id, store_id, job_id, provider, model, is_final, workspace_id, api_token_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [row.kind, job.is_mock ? fmt(0) : fmt(row.usd), job.month, job.day, job.user_id, job.team_id, row.storeId === undefined ? job.store_id : row.storeId, job.id, job.provider, job.model, row.isFinal, job.workspace_id, job.api_token_id],
  );
}

/** Closes the job with a row that brings its total to `target`. */
async function bookTo(tx: Queryable, job: JobRow, kind: 'actual_adjustment' | 'late_bill' | 'release', target: number, total: number): Promise<void> {
  await append(tx, job, { kind, usd: target - total, isFinal: true });
}

/**
 * The larger of the reported cost and the estimate (plan v3 rule); an unbilled failure (cost 0) goes to 0. An `exact` cost is booked as it is: the summed calls of a job
 * of several that failed part-way (apps/worker/src/seamless.ts), which the estimate of all of them would overcharge.
 */
function closingRow(costUsd: string | number, estimate: number, unbilledAsRelease: boolean, exact = false): { kind: 'actual_adjustment' | 'release'; target: number } {
  const cost = units(costUsd);
  return cost === 0 && unbilledAsRelease ? { kind: 'release', target: 0 } : { kind: 'actual_adjustment', target: exact ? cost : Math.max(cost, estimate) };
}

/** The reservation, written in the transaction that inserts the job (status queued). False when the job is not queued or already has rows. */
export async function reserve(tx: Queryable, jobId: string, estimateUsd: string | number): Promise<boolean> {
  const job = await lockJob(tx, jobId);
  if (job.status !== 'queued' || (await balance(tx, jobId)).rows > 0) return false;
  await append(tx, job, { kind: 'estimate', usd: units(estimateUsd), isFinal: false });
  return true;
}

export type Settlement =
  /** `tokens`: what the provider billed the job in tokens, when it says (jobs.provider_tokens). */
  | { status: 'succeeded'; costUsd: string | number; outputAssetId: string; posterAssetId: string | null; tokens?: number }
  /** `billed`: the provider ran and billed the job though we fail it (a clip we reject), so cost 0 keeps the estimate instead of meaning unbilled. `exact`: the cost is the exact sum of the calls billed (ProviderStatus exactCost), booked as it is. */
  | { status: 'failed'; costUsd: string | number; error: string; billed?: boolean; tokens?: number; exact?: boolean };

/** A running job reached the provider's final state: succeeded, or failed with the cost the provider reports (0 means unbilled). False when it is no longer running. */
export async function settle(pool: LedgerPool, jobId: string, s: Settlement): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const job = await lockJob(tx, jobId);
    const bal = await balance(tx, jobId);
    if (job.status !== 'running' || bal.final) return false;
    const { kind, target } = closingRow(s.costUsd, bal.estimate, s.status === 'failed' && !s.billed, s.status === 'failed' && s.exact);
    await bookTo(tx, job, kind, target, bal.total);
    if (s.status === 'succeeded') {
      await tx.query(`update jobs set status = 'succeeded', output_asset_id = $2, poster_asset_id = $3, provider_tokens = $4, finished_at = now() where id = $1`, [jobId, s.outputAssetId, s.posterAssetId, s.tokens ?? null]);
    } else {
      await tx.query(`update jobs set status = 'failed', error = $2, provider_tokens = $3, finished_at = now() where id = $1`, [jobId, s.error, s.tokens ?? null]);
    }
    return true;
  });
}

/** A failure the provider did not bill: brings the job to 0. A queued, submitting or running job becomes failed; a timed-out one keeps its status. False when the job is already closed. */
export async function release(pool: LedgerPool, jobId: string, error: string): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const job = await lockJob(tx, jobId);
    const bal = await balance(tx, jobId);
    if (bal.final || bal.rows === 0 || !['queued', 'submitting', 'running', 'timed_out', 'failed_unknown'].includes(job.status)) return false;
    await bookTo(tx, job, 'release', 0, bal.total);
    await tx.query(`update jobs set status = case when status in ('timed_out', 'failed_unknown') then status else 'failed' end, error = $2, finished_at = coalesce(finished_at, now()) where id = $1`, [jobId, error]);
    return true;
  });
}

/** The `jobs.error` of a job its member canceled while it was still queued; the UI shows it as canceled and the failure counts leave it out. */
export const CANCELED_ERROR = 'canceled by the member';

/** The member cancels their own job before the worker has claimed it: the estimate is released to 0 and the job becomes failed with CANCELED_ERROR. The row lock makes it race the worker's
 * queued -> submitting claim (an update that also checks the status), so exactly one wins. `started` when the job is no longer queued, `not_found` when it is missing, not the member's
 * or not in their workspace `workspaceId`. */
export async function cancelQueued(pool: LedgerPool, jobId: string, userId: string, workspaceId: string): Promise<'canceled' | 'started' | 'not_found'> {
  return withTransaction(pool, async (tx) => {
    if ((await tx.query('select 1 from jobs where id = $1 and user_id = $2 and workspace_id = $3', [jobId, userId, workspaceId])).rowCount === 0) return 'not_found';
    const job = await lockJob(tx, jobId);
    if (job.status !== 'queued') return 'started';
    const bal = await balance(tx, jobId);
    if (bal.rows > 0 && !bal.final) await bookTo(tx, job, 'release', 0, bal.total);
    await tx.query(`update jobs set status = 'failed', error = $2, finished_at = now() where id = $1`, [jobId, CANCELED_ERROR]);
    return 'canceled';
  });
}

/** The provider reported a final cost for a job we had given up on (timed_out or failed_unknown). A cost of 0 on a failed or canceled job means unbilled and releases the estimate; a late success keeps the larger of the cost and the estimate, as `settle` does, and so does a failure unless its cost is `exact`. */
export async function lateBill(pool: LedgerPool, jobId: string, costUsd: string | number, succeeded = false, tokens?: number, exact = false): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const job = await lockJob(tx, jobId);
    const bal = await balance(tx, jobId);
    if (bal.final || bal.rows === 0 || !['timed_out', 'failed_unknown'].includes(job.status)) return false;
    const { kind, target } = closingRow(costUsd, bal.estimate, !succeeded, !succeeded && exact);
    await bookTo(tx, job, kind === 'release' ? 'release' : 'late_bill', target, bal.total);
    if (tokens !== undefined) await tx.query('update jobs set provider_tokens = $2 where id = $1', [jobId, tokens]);
    return true;
  });
}

/** A job still unresolved 24 h after its timeout keeps its estimate and is closed with a final 0 USD actual_adjustment. False when it is not that old, not timed out, or already closed. */
export async function close24h(pool: LedgerPool, jobId: string): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const job = await lockJob(tx, jobId);
    const bal = await balance(tx, jobId);
    if (bal.final || bal.rows === 0 || !job.stale || !['timed_out', 'failed_unknown'].includes(job.status)) return false;
    await append(tx, job, { kind: 'actual_adjustment', usd: 0, isFinal: true });
    return true;
  });
}

export class StoreAssignmentError extends Error {
  constructor(readonly code: 'job_not_found' | 'invalid_store' | 'store_mapping_changed') {
    super(code);
  }
}

/** Moves a job to another store (null for none) and its net balance per old store with it, as a store_reassign pair. Later rows land on the new store. With `actorId`, the move is audited in the same transaction. */
export async function reassignStore(
  pool: LedgerPool, jobId: string, storeId: string | null, actorId?: string,
  guard?: { workspaceId: string; expectedErpCode?: string },
): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const job = await lockJob(tx, jobId, guard?.workspaceId);
    if (storeId !== null && guard) {
      // Job first, then destination. This lock conflicts with the erp-code writer's
      // row lock, without blocking the foreign-key checks of unrelated ledger rows.
      const { rows } = await tx.query(
        'select ($3::text is null or lower(erp_code) = lower($3)) as matches from stores where id = $1 and workspace_id = $2 and not hidden for no key update',
        [storeId, guard.workspaceId, guard.expectedErpCode ?? null],
      );
      if (guard.expectedErpCode !== undefined && !rows[0]?.matches) throw new StoreAssignmentError('store_mapping_changed');
      if (!rows[0]) throw new StoreAssignmentError('invalid_store');
    }
    if (job.store_id === storeId) return false;
    await tx.query('update jobs set store_id = $2 where id = $1', [jobId, storeId]);
    if (actorId) await audit(tx, { actorId, action: 'store.reassign', target: `job:${jobId}`, oldValue: { storeId: job.store_id }, newValue: { storeId } });
    const { rows } = await tx.query(`select store_id, sum(usd)::text as usd from cost_entries where job_id = $1 group by store_id having sum(usd) <> 0`, [jobId]);
    for (const r of rows) {
      await append(tx, job, { kind: 'store_reassign', usd: -units(r.usd), isFinal: false, storeId: r.store_id });
      await append(tx, job, { kind: 'store_reassign', usd: units(r.usd), isFinal: false, storeId });
    }
    return true;
  });
}

/** The company's workspace (packages/db COMPANY_WORKSPACE_ID): the company pays the rows that belong to no job, so they are filed under it. */
const COMPANY_WORKSPACE = 'ws_vet';

/** A row with no job: one bake-off row per provider, or an Admin's correction (the note is required). The required `ref` makes it idempotent. False when the ref was booked before. */
export async function bookShared(
  db: Queryable,
  e: { kind: SharedKind; usd: string | number; month: string; provider?: string; model?: string; ref: string; note?: string },
): Promise<boolean> {
  if (!e.ref?.trim()) throw new Error('a shared cost row needs a ref');
  const { rowCount } = await db.query(
    `insert into cost_entries (kind, usd, month, provider, model, is_final, ref, note, workspace_id) values ($1, $2, $3, $4, $5, true, $6, $7, $8) on conflict (ref) do nothing`,
    [e.kind, fmt(units(e.usd)), e.month, e.provider ?? null, e.model ?? null, e.ref, e.note ?? null, COMPANY_WORKSPACE],
  );
  return rowCount === 1;
}

/**
 * The cost of one LLM call, with the provider and model that answered it, once per source: a job's Enhance or product check (on the job, its user, team, store and Run day; not final, as it never closes the
 * job), a suggestion or translation run (no job; the run's user, that user's team now and the run's ICT day; final), a reference-video analysis (no job; the analysis' user, team, store and
 * ICT day; final; a later call on it, such as the scene prompts backfill, names itself with `step`), or one paid call of a Smart Remake (`step` names it, e.g. '3:edit'; like an analysis, on the remake's own row, booked as the call returns so a stopped worker
 * leaves at most one call unbooked), or one scene write of a storyboard (`step` names it, e.g. 'write:2'; on the board's user, team, store, ICT day and the agent
 * connection that started it, if any; final). False when the cost is null or rounds to 0 USD, or the source was booked before.
 */
export async function bookLlm(
  db: Queryable,
  source: { enhance: string } | { qc: string } | { suggestion: string } | { analysis: string; step?: string } | { remake: string; step: string } | { storyboard: string; step: string },
  call: { costUsd: number | null; provider: string; model: string },
): Promise<boolean> {
  const usd = call.costUsd === null ? 0 : units(call.costUsd);
  if (usd === 0) return false;
  // A job's rows take its Run month: a product check that answers after that month was closed (a job run just before midnight on its last day) lands in the closed month; rare.
  const [from, id, ref] = 'enhance' in source || 'qc' in source
    ? [`select created_at, workspace_id, user_id, team_id, store_id, id as job_id, false as is_final, api_token_id from jobs where id = $4`, 'enhance' in source ? source.enhance : source.qc, 'enhance' in source ? `llm:enhance:${source.enhance}` : `llm:qc:${source.qc}`]
    : 'suggestion' in source
      ? [`select r.created_at, r.workspace_id, r.user_id, u.team_id, null::text as store_id, null::text as job_id, true as is_final, r.api_token_id
            from suggestion_runs r join users u on u.id = r.user_id where r.id = $4`, source.suggestion, `llm:suggestion:${source.suggestion}`]
      : 'analysis' in source
        ? [`select created_at, workspace_id, user_id, team_id, store_id, null::text as job_id, true as is_final, api_token_id from analyses where id = $4`, source.analysis, `llm:analysis:${source.analysis}${source.step ? `:${source.step}` : ''}`]
        : 'remake' in source
          ? [`select created_at, workspace_id, user_id, team_id, store_id, null::text as job_id, true as is_final, api_token_id from remakes where id = $4`, source.remake, `llm:remake:${source.remake}:${source.step}`]
          : [`select created_at, workspace_id, user_id, team_id, store_id, null::text as job_id, true as is_final, api_token_id from storyboards where id = $4`, source.storyboard, `llm:storyboard:${source.storyboard}:${source.step}`];
  const { rowCount } = await db.query(
    `insert into cost_entries (kind, usd, month, day, user_id, team_id, store_id, job_id, provider, model, is_final, ref, workspace_id, api_token_id)
     select 'llm', $1, to_char(s.created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM'), (s.created_at at time zone 'Asia/Ho_Chi_Minh')::date,
            s.user_id, s.team_id, s.store_id, s.job_id, $5, $2, s.is_final, $3, s.workspace_id, s.api_token_id
       from (${from}) s
     on conflict (ref) do nothing`,
    [fmt(usd), call.model, ref, id, call.provider],
  );
  return rowCount === 1;
}

/**
 * Records the provider's invoice total for a month and books the difference to everything the ledger already holds for that
 * provider and month (job rows, bake-off rows, earlier invoice_diff rows), so entering the same invoice again books nothing
 * and a corrected total books only the new difference. Returns the difference booked now, in USD. With `actorId` (null for the system: the
 * worker's daily Vertex booking), an entry that changes the invoice total or books a difference is audited as invoice.enter in the same transaction.
 */
export async function bookInvoice(pool: LedgerPool, i: { month: string; provider: string; totalUsd: string | number }, actorId?: string | null): Promise<string> {
  if (!MONTH.test(i.month)) throw new Error(`not a month: ${i.month}`);
  return withTransaction(pool, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`invoice:${i.month}:${i.provider}`]);
    const before = (await tx.query('select total_usd::text as total from provider_invoices where month = $1 and provider = $2', [i.month, i.provider])).rows[0]?.total as string | undefined;
    await tx.query(
      `insert into provider_invoices (month, provider, total_usd) values ($1, $2, $3)
       on conflict (month, provider) do update set total_usd = excluded.total_usd, updated_at = now()`,
      [i.month, i.provider, fmt(units(i.totalUsd))],
    );
    const { rows } = await tx.query(
      `select coalesce(sum(usd), 0)::text as booked, count(*) filter (where kind = 'invoice_diff')::int as diffs from cost_entries where month = $1 and provider = $2`,
      [i.month, i.provider],
    );
    const diff = units(i.totalUsd) - units(rows[0].booked);
    if (diff !== 0) {
      await tx.query(
        `insert into cost_entries (kind, usd, month, provider, is_final, ref, workspace_id) values ('invoice_diff', $1, $2, $3, true, $4, $5)`,
        [fmt(diff), i.month, i.provider, `invoice-${i.month}-${i.provider}-${rows[0].diffs + 1}`, COMPANY_WORKSPACE],
      );
    }
    if (actorId !== undefined && (before !== fmt(units(i.totalUsd)) || diff !== 0)) {
      await audit(tx, {
        actorId, action: 'invoice.enter', target: `invoice:${i.month}:${i.provider}`,
        oldValue: before === undefined ? null : { totalUsd: before }, newValue: { totalUsd: fmt(units(i.totalUsd)), bookedUsd: fmt(diff) },
      });
    }
    return fmt(diff);
  });
}
