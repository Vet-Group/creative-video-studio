import { pool } from '@/lib/auth';
import { ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE } from '@/lib/erp-personal';
import { guard } from '@/lib/session';

// The ERP bridge checks this before sending an upload, estimate or confirmation.
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  if (g.workspaceId !== ERP_PERSONAL_WORKSPACE || g.session.user.id !== ERP_PERSONAL_USER ||
      g.session.user.role !== 'member' || g.session.agent?.readOnly !== false) {
    return Response.json({ error: 'erp_personal_workspace_unavailable' }, { status: 403 });
  }
  const { rows } = await pool.query(
    `select not exists (select 1 from workspace_members where workspace_id = $1 and user_id <> $2)
       and exists (select 1 from users where id = $2 and not system) as isolated`,
    [ERP_PERSONAL_WORKSPACE, ERP_PERSONAL_USER],
  );
  if (rows[0]?.isolated !== true) return Response.json({ error: 'erp_personal_workspace_unavailable' }, { status: 403 });
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
