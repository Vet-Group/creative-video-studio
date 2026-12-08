import { ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { guard } from '@/lib/session';

// The ERP bridge checks this before sending an upload, estimate or confirmation.
export async function GET(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  if (g.workspaceId !== ERP_PERSONAL_WORKSPACE || g.session.user.id !== ERP_PERSONAL_USER ||
      g.session.user.role !== 'member' || g.session.agent?.readOnly !== false) {
    return Response.json({ error: 'erp_personal_workspace_unavailable' }, { status: 403 });
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
