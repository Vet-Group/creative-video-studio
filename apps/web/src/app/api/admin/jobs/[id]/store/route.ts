import { StoreAssignmentError, reassignStore } from '@cvs/core/ledger';
import { ERP_CODE, bad, readBody } from '@/lib/admin';
import { type RouteContext } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { guard } from '@/lib/session';

/**
 * Admin: re-assign a clip's (job's) store, `{ storeId }` being a visible store or null for none. The job's whole balance moves to the new
 * store as a store_reassign pair in the ledger, with an audit entry, in one transaction.
 */
export async function PUT(request: Request, context: RouteContext) {
  return assign(request, context, false);
}

// ERP uses PATCH so an older Video release cannot silently ignore the store-code condition.
export async function PATCH(request: Request, context: RouteContext) {
  return assign(request, context, true);
}

async function assign(request: Request, { params }: RouteContext, erp: boolean) {
  const g = await guard(request, 'admin');
  if (g.error) return g.error;
  if (erp && !g.session.agent?.erpActor) return Response.json({ error: 'forbidden' }, { status: 403 });
  const { id } = await params;
  const body = await readBody(request);
  const storeId = body?.storeId;
  if (storeId !== null && typeof storeId !== 'string') return bad('storeId must be a store id or null');
  const expected = body?.expectedErpCode;
  if (erp && (storeId === null ? expected !== undefined : typeof expected !== 'string' || !ERP_CODE.test(expected))) {
    return bad('expectedErpCode is required for a store assignment and omitted when clearing it');
  }
  try {
    const changed = await reassignStore(pool, id, storeId, g.session.user.id, {
      workspaceId: g.workspaceId, ...(erp && typeof expected === 'string' ? { expectedErpCode: expected } : {}),
    });
    return Response.json({ id, storeId, changed });
  } catch (error) {
    if (!(error instanceof StoreAssignmentError)) throw error;
    if (error.code === 'store_mapping_changed') return Response.json({ error: error.code }, { status: 409 });
    if (error.code === 'job_not_found') return bad('not found', 404);
    return bad('storeId must be the id of a visible store');
  }
}
