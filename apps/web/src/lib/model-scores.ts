// The recommendation score of a model, computed on every request from what the app has harvested: the prior quality (a bake-off record or a public
// leaderboard, model_configs.pass_seed_*), staff Pass/Fail marks, and how often its real jobs end well. The best-scoring model of a picker gets the badge.
import { CANCELED_ERROR } from '@cvs/core/ledger';
import { ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { pool } from '@/lib/auth';

export interface ModelStats {
  passes: number;
  total: number;
  ok: number;
  bad: number;
}

/** Each real job outcome counts against 4 assumed successes, so one early failure dents a model without sinking it. */
const RELIABILITY_PRIOR = 4;
/** Quality counts 2 assumed passes in 4 marks, so one or two marks move a model only part of the way and a long record outweighs them. */
const QUALITY_PRIOR = { passes: 2, total: 4 };

/** Quality is the pass rate drawn toward 0.5 (exactly 0.5 while nothing is counted), reliability the share of real jobs that ended well; the score is 0-100. */
export function scoreOf(s: ModelStats) {
  const passRate = s.total > 0 ? s.passes / s.total : null;
  const reliability = (s.ok + RELIABILITY_PRIOR) / (s.ok + s.bad + RELIABILITY_PRIOR);
  const quality = (s.passes + QUALITY_PRIOR.passes) / (s.total + QUALITY_PRIOR.total);
  return { passRate, reliability, score: Math.round(100 * quality * reliability) };
}

/**
 * `best`: the highest score, the cheaper on a tie, then by id (what a picker pre-selects). `recommended`: the best, unless every choice scores the same
 * (nothing tells them apart yet) or there is only one.
 */
export function rank(models: { id: string; score: number; usd: number }[]): { best: string | null; recommended: string | null } {
  const sorted = [...models].sort((a, b) => b.score - a.score || a.usd - b.usd || a.id.localeCompare(b.id));
  const first = sorted[0];
  return { best: first?.id ?? null, recommended: first && first.score > sorted[sorted.length - 1]!.score ? first.id : null };
}

/**
 * Prior plus marked passes and totals, and real job outcomes, per model. With `feature` only that feature's marks and jobs count (a model can serve
 * several features); without it every one does. Marks on deleted or purged results count too.
 */
export async function modelStats(feature: string | null): Promise<Map<string, ModelStats>> {
  const { rows } = await pool.query(
    `select m.id, coalesce(m.pass_seed_passes, 0) + coalesce(v.passes, 0) as passes, coalesce(m.pass_seed_total, 0) + coalesce(v.total, 0) as total,
            coalesce(o.ok, 0) as ok, coalesce(o.bad, 0) as bad
       from model_configs m
       left join (select j.model, (count(*) filter (where v.verdict = 'pass'))::int as passes, count(*)::int as total
                    from verdicts v join jobs j on j.id = v.job_id where j.workspace_id <> $2 and ($1::text is null or j.feature = $1) group by j.model) v on v.model = m.id
       left join (select model, (count(*) filter (where status = 'succeeded'))::int as ok,
                         (count(*) filter (where status in ('failed', 'failed_unknown', 'timed_out') and error is distinct from '${CANCELED_ERROR}'))::int as bad
                    from jobs where workspace_id <> $2 and not is_mock and ($1::text is null or feature = $1) group by model) o on o.model = m.id
      where m.enabled`,
    [feature, ERP_PERSONAL_WORKSPACE],
  );
  return new Map(rows.map((r: Record<string, unknown>) => [r.id as string, { passes: Number(r.passes), total: Number(r.total), ok: Number(r.ok), bad: Number(r.bad) }]));
}

/**
 * The median and 75th percentile, in seconds, of each model's run time (start to finish, without the queue wait) over its latest 50 succeeded jobs of
 * `feature`, any member's, as modelStats counts them; a model with fewer than 3 is left out, so a form shows no wait it cannot back.
 */
export async function runTimes(feature: string): Promise<Map<string, { p50: number; p75: number }>> {
  const { rows } = await pool.query(
    `select model, percentile_disc(0.5) within group (order by secs) as p50, percentile_disc(0.75) within group (order by secs) as p75
       from (select model, extract(epoch from finished_at - coalesce(started_at, created_at))::float8 as secs, row_number() over (partition by model order by finished_at desc) as n
               from jobs where workspace_id <> $2 and feature = $1 and status = 'succeeded' and not is_mock and finished_at is not null) j
      where n <= 50 and secs > 0 group by model having count(*) >= 3`,
    [feature, ERP_PERSONAL_WORKSPACE],
  );
  return new Map(rows.map((r: Record<string, unknown>) => [r.model as string, { p50: Number(r.p50), p75: Number(r.p75) }]));
}
