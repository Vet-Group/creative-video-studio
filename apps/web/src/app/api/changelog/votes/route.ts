import { readJson } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { CHANGELOG } from '@/lib/changelog';
import { visibleEntries } from '@/lib/changelog-seen';
import { guard, impersonationRefusal, isImpersonated } from '@/lib/session';

const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** The signed-in member's votes on changelog entries, keyed by the entry's `at`; for an Admin also every entry's helpful and not-helpful counts. */
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const mine = Object.fromEntries((await pool.query('select entry_at, vote from changelog_votes where user_id = $1', [g.session.user.id])).rows.map((r) => [r.entry_at, r.vote]));
  if (g.session.user.role !== 'admin') return Response.json({ mine });
  const counts = Object.fromEntries(
    (await pool.query(`select entry_at, count(*) filter (where vote = 1)::int as up, count(*) filter (where vote = -1)::int as down from changelog_votes group by entry_at`)).rows.map((r) => [
      r.entry_at,
      { up: r.up, down: r.down },
    ]),
  );
  return Response.json({ mine, counts });
}

/** Sets the member's vote on one entry they can see: `{ at, vote }` with vote 1 (helpful), -1 (not) or 0 (take it back). */
export async function PUT(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  if (isImpersonated(g.session)) return impersonationRefusal(); // an Admin checking a member's view must not vote in their name
  const b = (await readJson(request)) as { at?: unknown; vote?: unknown } | null;
  const at = typeof b?.at === 'string' ? b.at : '';
  if (!visibleEntries(CHANGELOG, g.session.user.role === 'admin').some((e) => e.at === at)) return bad('at must name a changelog entry');
  if (b?.vote !== 1 && b?.vote !== -1 && b?.vote !== 0) return bad('vote must be 1, -1 or 0');
  const userId = g.session.user.id;
  if (b.vote === 0) await pool.query('delete from changelog_votes where user_id = $1 and entry_at = $2', [userId, at]);
  else
    await pool.query(
      `insert into changelog_votes (user_id, entry_at, vote) values ($1, $2, $3)
         on conflict (user_id, entry_at) do update set vote = excluded.vote, voted_at = now()`,
      [userId, at, b.vote],
    );
  return Response.json({ at, vote: b.vote });
}
