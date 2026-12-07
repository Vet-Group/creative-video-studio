import { audit } from '@cvs/core/audit';
import { withTransaction } from '@cvs/core/ledger';
import { bad, pgCode, readBody } from '@/lib/admin';
import { type RouteContext } from '@/lib/assets';
import { pool } from '@/lib/auth';
import { guard } from '@/lib/session';

/**
 * VET ERP's store code, ERP's own rule (review-unify m5, the same in ERP, POD and VET Ads): a letter or digit, then letters, digits, `-`, `_`, `.`, at most 64
 * (ERP's VET Channel Store name, e.g. BLACK-VOICE). One code is one store whatever its case (ERP's names and VET Ads' index ignore case).
 */
export const ERP_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Admin: link a store to its VET ERP store (owner decision, 2026-12-07): body `{ erpCode }`, the one shared key between ERP and this app. Idempotent: the
 * same code again changes nothing; another code replaces it. A code another store holds is 409 `erp_code_taken` (unlink that one first). Never renames,
 * re-creates or removes a store. Audited `store.erp_code`. (ERP's own service is let in by the ERP sign-in, once that ships here.)
 */
export async function PUT(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'admin');
  if (g.error) return g.error;
  const { id } = await params;
  const { erpCode } = (await readBody(request)) ?? {};
  const code = typeof erpCode === 'string' ? erpCode.trim() : '';
  if (!ERP_CODE.test(code)) return bad('erpCode must be an ERP store code: letters, digits, - _ . (at most 64)');
  return setErpCode(g.session.user.id, g.workspaceId, id, code);
}

/** Admin: unlink a store from VET ERP (its `erpCode` back to null). Idempotent. Audited `store.erp_code`. */
export async function DELETE(request: Request, { params }: RouteContext) {
  const g = await guard(request, 'admin');
  if (g.error) return g.error;
  const { id } = await params;
  return setErpCode(g.session.user.id, g.workspaceId, id, null);
}

async function setErpCode(actorId: string, workspaceId: string, id: string, code: string | null): Promise<Response> {
  try {
    return await withTransaction(pool, async (tx): Promise<Response> => {
      const old = (await tx.query('select erp_code from stores where id = $1 and workspace_id = $2 for update', [id, workspaceId])).rows[0] as { erp_code: string | null } | undefined;
      if (!old) return bad('not found', 404);
      if (old.erp_code === code) return Response.json({ id, erpCode: code, changed: false });
      if (code) {
        const other = (await tx.query('select id from stores where lower(erp_code) = lower($1) and id <> $2', [code, id])).rows[0] as { id: string } | undefined;
        if (other) return Response.json({ error: 'erp_code_taken', storeId: other.id }, { status: 409 });
      }
      await tx.query('update stores set erp_code = $2 where id = $1', [id, code]);
      await audit(tx, { actorId, action: 'store.erp_code', target: `store:${id}`, oldValue: { erpCode: old.erp_code }, newValue: { erpCode: code } });
      return Response.json({ id, erpCode: code, changed: true });
    });
  } catch (e) {
    if (pgCode(e) === '23505' && code) { // two calls racing for one code: the unique constraint refused the second; same answer as the check
      const other = (await pool.query('select id from stores where lower(erp_code) = lower($1) and id <> $2', [code, id])).rows[0] as { id: string } | undefined;
      return Response.json({ error: 'erp_code_taken', ...(other ? { storeId: other.id } : {}) }, { status: 409 });
    }
    throw e;
  }
}
