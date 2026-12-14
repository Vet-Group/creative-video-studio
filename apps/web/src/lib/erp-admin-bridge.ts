import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { COMPANY_WORKSPACE_ID } from '@cvs/db';
import type { RequestSession } from './session';

const HEADER = 'x-cvs-erp-admin';
// User IDs are immutable. The reserved principal stays restricted across PAT rotation
// and even when its deployment variables are missing or disagree with the database.
export const ERP_ADMIN_BRIDGE_USER_ID = 'svc_erp_video_admin_bridge';
export const isErpAdminBridgeUser = (id: string) => id === ERP_ADMIN_BRIDGE_USER_ID;
const ID = '[A-Za-z0-9_-]{1,80}';
/** The fields of the admin writes ERP may send (ERP item 80, the Video admin pages in Seller): nothing else is read from the body, so a write cannot reach the Vertex accounts, the BytePlus pack, a ref or a user. */
const SETTINGS_FIELDS = ['monthlyCapUsd', 'featuresMonthlyCapUsd', 'memberDailyUsdCap', 'memberMonthlyUsdCap', 'balanceWarningUsd', 'memberDailyClipCap', 'memberDailyAnalysisCap', 'featureCaps', 'models'] as const;
const allowed: [readonly string[], RegExp, (readonly string[])?][] = [
  [['GET', 'POST'], /^\/api\/admin\/apps$/],
  [['PATCH'], new RegExp(`^/api/admin/apps/${ID}$`)],
  [['GET', 'POST'], /^\/api\/admin\/teams$/],
  [['PATCH'], new RegExp(`^/api/admin/teams/${ID}$`)],
  [['PATCH'], new RegExp(`^/api/admin/jobs/${ID}/store$`)],
  [['GET', 'PUT', 'DELETE'], new RegExp(`^/api/jobs/${ID}/example$`)],
  // The Library of an ERP admin, with the results of system accounts (`system=1`, ERP 09/12/2026); read only.
  [['GET'], /^\/api\/library$/],
  // The Admin pages ERP shows in its Video admin screen (ERP item 77): Costs, the weekly report, Queues and the audit log; read only.
  [['GET'], /^\/api\/admin\/(costs|report|queues|audit)$/],
  // The rest of the read-only Admin pages (ERP item 80): overview, ratings, workspaces, settings, usage, detailed costs, billing, their CSV and the feedback board.
  // Only GET. Never adjustments, invoices, rates, closing a month, settings, workspaces, feedback triage or impersonation. Not users either: /api/admin/users is in agent-access DENY_ALL (ERP owns the people).
  [['GET'], /^\/api\/admin\/(overview|ratings|workspaces|settings|usage|usage\/csv|billing|billing\/csv|report\/csv)$/],
  [['GET'], /^\/api\/admin\/costs\/(detail|balances|vertex|summary)$/],
  [['GET'], /^\/api\/feedback$/],
  // Seller's store-code screen (ERP 14/12/2026): list the stores and link or unlink one ERP store code. Never create, rename or delete a store.
  [['GET'], /^\/api\/admin\/stores$/],
  [['PUT', 'DELETE'], new RegExp(`^/api/admin/stores/${ID}/erp-code$`)],
  // Seller's four Video admin writes (ERP 14/12/2026), each with a fixed set of body fields: the caps, feature caps and model switches of Settings; a cost adjustment;
  // closing a past month (it mails the Lark recipients); a feedback status or note. Never users (DENY_ALL), Vertex accounts, the BytePlus pack, invoices, rates, reopening a month or impersonation.
  [['PUT'], /^\/api\/admin\/settings$/, SETTINGS_FIELDS],
  [['POST'], /^\/api\/admin\/costs\/adjustments$/, ['month', 'usd', 'note']],
  [['POST'], /^\/api\/admin\/billing\/close$/, ['month']],
  [['PATCH'], new RegExp(`^/api/admin/feedback/${ID}$`), ['status', 'adminNote']],
];
const EVENT = /^(\d{10}) ([A-Za-z0-9_-]{1,320}) ([a-f0-9]{64})$/;
const MAX_BYTES = 1_000_000; // Same bound as agentGate's confirmed request body.
const deny = () => Response.json({ error: 'erp_admin_bridge_forbidden' }, { status: 403 });

/** An optional, dedicated company-workspace PAT cannot be used on ordinary user, paid, or token-management routes.
 * An independent HMAC binds the ERP actor and request to the companion bridge; native agent confirmations still apply.
 */
export async function erpAdminActor(request: Request, session: RequestSession, now = Date.now()): Promise<string | null | Response> {
  const tokenId = process.env.CVS_ERP_ADMIN_BRIDGE_TOKEN_ID;
  const dedicatedUser = isErpAdminBridgeUser(session.user.id);
  const configuredToken = Boolean(tokenId && session.agent?.tokenId === tokenId);
  const header = request.headers.get(HEADER);
  if (!dedicatedUser && !configuredToken && header === null) return null;
  const key = process.env.CVS_ERP_ADMIN_BRIDGE_KEY;
  const url = new URL(request.url);
  if (!dedicatedUser || !configuredToken || !key || !/^[a-f0-9]{64}$/.test(key) || !session.agent || session.agent.kind !== 'pat' || session.agent.via !== 'bearer' ||
      session.user.role !== 'admin' ||
      session.workspace?.workspaceId !== COMPANY_WORKSPACE_ID || request.headers.has('cookie')) return deny();
  const route = allowed.find(([methods, path]) => methods.includes(request.method) && path.test(url.pathname));
  if (!route) return deny();
  const event = EVENT.exec(header ?? '');
  if (!event) return deny();
  const [, timestamp = '', encoded = '', signature = ''] = event;
  if (Math.abs(now - Number(timestamp) * 1000) > 60_000) return deny();
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return deny();
  const parts: Uint8Array[] = [];
  let length = 0;
  const reader = request.clone().body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > MAX_BYTES) {
          void reader.cancel();
          return deny();
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const raw = Buffer.concat(parts, length);
  const fields = route[2];
  if (fields) {
    let sent: unknown;
    try {
      sent = JSON.parse(raw.toString('utf8'));
    } catch {
      return deny();
    }
    if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return deny();
    const names = Object.keys(sent);
    if (!names.length || names.some((name) => !fields.includes(name))) return deny();
  }
  const hash = createHash('sha256').update(raw).digest('hex');
  const expected = createHmac('sha256', Buffer.from(key, 'hex'))
    .update([timestamp, encoded, request.method, url.pathname + url.search, hash].join('\n')).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return deny();
  const actor = Buffer.from(encoded, 'base64url').toString('utf8');
  if (!/^[^\s\p{C}]{1,160}$/u.test(actor) || Buffer.from(actor).toString('base64url') !== encoded) return deny();
  return actor;
}