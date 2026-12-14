// Agent access (the "Connect AI" settings section): a personal access token or an OAuth connection (lib/oauth.ts) acts as its creator in one workspace.
// `guard()` is the only place an agent identity is accepted (lib/session.ts): pages and currentUser never read it. Every agent write needs a single-use
// confirm token bound to the exact request; a paid create goes through the same team and company caps as a browser Run and takes the connection's lock in the transaction that spends.
import { ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { audit } from '@cvs/core/audit';
import { type Queryable, withTransaction } from '@cvs/core/ledger';
import { tokenMonthSpend } from '@cvs/core/limits';
import { pool } from './auth';
import { erpAdminActor } from './erp-admin-bridge';
import { guard, impersonationRefusal, isImpersonated, type RequestSession, resolveWorkspace, sameOrigin } from './session';

/** `readOnly`: the connection may only read (agentGate refuses every write but the CONFIRM_EXEMPT reads with read_only). */
export type AgentInfo = { tokenId: string; kind: 'pat' | 'oauth'; clientId: string | null; readOnly: boolean; via: 'bearer' | 'mcp'; erpActor?: string };

/** The agent session of an in-process MCP tool call (set only by /api/mcp): guard() takes it from here, never from a header. */
export const agentContext = new AsyncLocalStorage<RequestSession>();
/** The requests an MCP tool built in-process (lib/mcp/context.ts, and the custom-app run it delegates): the only ones agentContext's session applies to. */
export const inProcessRequests = new WeakSet<Request>();
/**
 * The /api/jobs requests a paid storyboard route built in-process (lib/in-process.ts runJob `chargedUsd`) after the agent confirmed and was charged the route's
 * total, each mapped to its share of that total in USD: agentPrecheck and agentSession's per-connection request limit let them through, and /api/jobs refuses
 * one whose price rose above its share (409 confirm_stale). Server-built Request objects only, so no HTTP request can be in it.
 */
export const chargedRequests = new WeakMap<Request, string>();

export const CONFIRM_HEADER = 'x-cvs-confirm';
/** Active (unrevoked, unexpired) connections a user may hold. */
export const MAX_ACTIVE_TOKENS = 10;
export const PAT_DAYS = [7, 30, 90] as const;
const PAT = /^cvs_pat_([A-Za-z0-9]{12})_[A-Za-z0-9_-]{43}$/;
const OAT = /^cvs_oat_[A-Za-z0-9_-]{43}$/;
// The scheme is case-insensitive (RFC 9110 §11.1) and pasted snippets often carry two spaces.
const BEARER = /^Bearer\s+(cvs_(?:pat|oat)_\S*)$/i;
const SESSION_COOKIE = /(?:^|;)\s*(?:__Secure-)?better-auth\.session_token=/;
const CONFIRM_TTL_S = 600;
/** The largest body a confirm hashes (the clone is held in memory); JSON admin and run bodies are a few KB. */
const MAX_CONFIRM_BODY = 1_000_000;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest();
const fail = (error: string, status: number) => Response.json({ error }, { status });

/** The 12-character public id of a connection (api_tokens.id). */
export const newTokenId = () => Array.from(randomBytes(12), (b) => ALNUM[b % ALNUM.length]).join('');

/** A new personal access token: `cvs_pat_<12-char public id>_<43-char secret>`; only the sha256 of the whole string is stored. */
export function newPat(): { id: string; token: string; hash: Buffer } {
  const id = newTokenId();
  const token = `cvs_pat_${id}_${randomBytes(32).toString('base64url')}`;
  return { id, token, hash: sha256(token) };
}

/**
 * Creates a PAT connection for `userId` in `workspaceId` that expires after `days`, or never (null), and with `readOnly` may only read; 'too_many'
 * when the user already holds MAX_ACTIVE_TOKENS active ones. The secret is returned once.
 */
export async function createPat(i: { userId: string; workspaceId: string; name: string; days: (typeof PAT_DAYS)[number] | null; readOnly?: boolean }) {
  return withTransaction(pool, async (tx): Promise<{ id: string; token: string; expiresAt: string | null } | 'too_many'> => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('agent-create:' || $1))`, [i.userId]);
    const active = (await tx.query(`select count(*)::int as n from api_tokens where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())`, [i.userId])).rows[0].n;
    if (active >= MAX_ACTIVE_TOKENS) return 'too_many';
    const { id, token, hash } = newPat();
    const expiresAt = (
      await tx.query(
        `insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash, expires_at, read_only)
         values ($1, $2, $3, 'pat', $4, $5, now() + $6::int * interval '1 day', $7) returning expires_at`,
        [id, i.userId, i.workspaceId, i.name, hash, i.days, i.readOnly ?? false],
      )
    ).rows[0].expires_at?.toISOString() ?? null;
    await audit(tx, { actorId: i.userId, action: 'agent.token_create', target: `api_token:${id}`, newValue: { kind: 'pat', name: i.name, workspaceId: i.workspaceId, expiresAt, readOnly: i.readOnly ?? false } });
    return { id, token, expiresAt };
  });
}

/** How recent the sign-in must be to mint a token (POST /api/agent-access/tokens): a stolen long-lived cookie alone cannot. */
export const TOKEN_CREATE_FRESH_MS = 10 * 60 * 1000;

/**
 * The gate of the Settings "Connect AI" routes: a signed-in user's own cookie session (an agent is refused by the deny set below), not one opened with
 * "sign in as", and for a write a request this app's page sent (sameOrigin). A member manages only their own connections (tokenScope).
 */
export async function tokenUser(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g;
  if (isImpersonated(g.session)) return { error: impersonationRefusal() };
  if (request.method !== 'GET' && !sameOrigin(request)) return { error: fail('forbidden origin', 403) };
  return g;
}

/** Whose connections the caller of a tokenUser route may see and manage: null for an Admin (everyone's), else their own user id. */
export const tokenScope = (session: RequestSession) => (session.user.role === 'admin' ? null : session.user.id);

// The identity set an agent never touches (users, credentials, sessions, impersonation, tokens), every method; and the writes that change a name or email or create accounts.
// The storyboard app is open to agents over REST since 2026-12-05 (owner decision): its paid writes confirm themselves (CONFIRM_EXEMPT), the others take the guard's confirm.
const DENY_ALL = ['/api/admin/users', '/api/auth', '/api/me/stop-impersonating', '/api/me/sessions', '/api/agent-access', '/api/oauth'];
const DENY_WRITES = ['/api/me/profile', '/api/admin/workspaces'];
const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/**
 * Refuses an agent request before its handler runs (bad path, deny set, a bad or spent confirm) and audits it as agent.refused with the connection, method,
 * path and reason, never the token or its hash. The per-connection rate limit bounds the rows.
 */
export async function agentRefused(session: RequestSession, request: Request, error: string, status: number): Promise<Response> {
  const agent = session.agent!;
  const newValue = { method: request.method, path: new URL(request.url).pathname, reason: error, workspaceId: session.workspace?.workspaceId ?? null, via: agent.via };
  await audit(pool, { actorId: session.user.id, action: 'agent.refused', target: `api_token:${agent.tokenId}`, newValue });
  return fail(error, status);
}

/** A path an agent may not send at all (400): an encoded slash or backslash, or a `.` or `..` segment (plain or encoded), which routing and the deny set could read differently. */
export const agentBadPath = (rawPath: string) => /%2f|%5c/i.test(rawPath) || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(rawPath);

/** True when an agent may not send `method` to `rawPath`. The path is decoded and repeated slashes collapsed first, so `%2F` or `//` cannot slip past. */
export function agentDenied(method: string, rawPath: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(rawPath).replace(/\/{2,}/g, '/');
  } catch {
    return true;
  }
  if (DENY_ALL.some((root) => under(path, root))) return true;
  const write = method !== 'GET' && method !== 'HEAD';
  return write && (DENY_WRITES.some((root) => under(path, root)) || /^\/api\/workspaces\/[^/]+\/members(\/|$)/.test(path));
}

/** The agent writes guard() lets through without its own confirm, by exact method and route (`[id]` is one path segment). `paid` routes confirm
 * themselves (agentPrecheck + agentCharge); `delegates` builds a paid request to /api/jobs, which does. */
export const CONFIRM_EXEMPT = [
  { method: 'POST', route: '/api/assets', reason: 'upload' },
  { method: 'POST', route: '/api/assets/presign-video', reason: 'upload' },
  { method: 'POST', route: '/api/assets/finalize-video', reason: 'upload' },
  { method: 'POST', route: '/api/jobs/[id]/cancel', reason: 'cancel' },
  { method: 'POST', route: '/api/library/zip', reason: 'read' },
  { method: 'POST', route: '/api/library/lookbook', reason: 'read' },
  { method: 'POST', route: '/api/jobs', reason: 'paid' },
  { method: 'POST', route: '/api/remakes', reason: 'paid' },
  { method: 'POST', route: '/api/analyses', reason: 'paid' },
  { method: 'POST', route: '/api/suggestions', reason: 'paid' },
  { method: 'POST', route: '/api/custom-apps/[id]/run', reason: 'delegates' },
  { method: 'POST', route: '/api/storyboards', reason: 'paid' },
  { method: 'POST', route: '/api/storyboards/[id]/rewrite', reason: 'paid' },
  { method: 'POST', route: '/api/storyboards/[id]/images', reason: 'paid' },
  { method: 'POST', route: '/api/storyboards/[id]/render', reason: 'paid' },
  { method: 'POST', route: '/api/storyboards/[id]/scenes/[key]/clip', reason: 'paid' },
  { method: 'POST', route: '/api/storyboards/[id]/seamless', reason: 'paid' },
] as const;
const EXEMPT = CONFIRM_EXEMPT.map((e) => ({ method: e.method, reason: e.reason, pattern: new RegExp(`^${e.route.replace(/\[[^\]]+\]/g, '[^/]+')}$`) }));
const exempt = (method: string, path: string) => EXEMPT.find((e) => e.method === method && e.pattern.test(path));
export const confirmExempt = (method: string, path: string) => exempt(method, path) !== undefined;

/** JSON with object keys sorted at every level, so two sends of one body hash the same. */
export function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJSON(v ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJSON(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The hash a confirm binds: of the canonical JSON when the bytes are JSON, else of the raw bytes (empty for no body). */
export function bodyHash(bytes: Uint8Array): string {
  if (bytes.length > 0) {
    try {
      return sha256(canonicalJSON(JSON.parse(Buffer.from(bytes).toString('utf8')))).toString('hex');
    } catch {
      // not JSON: the raw bytes
    }
  }
  return sha256(bytes).toString('hex');
}

const confirmKey = () => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set: agent confirm tokens cannot be signed');
  return createHmac('sha256', secret).update('cvs-agent-confirm').digest();
};
type Bound = { tokenId: string; method: string; path: string; hash: string; erpActor?: string };
const macOf = (b: Bound, estimate: string, nonce: string, exp: string) =>
  createHmac('sha256', confirmKey()).update([b.tokenId, b.method, b.path, b.hash, estimate, nonce, exp, ...(b.erpActor ? [Buffer.from(b.erpActor).toString('base64url')] : [])].join('|')).digest();

/** A confirm token `<nonce>.<exp>.<estimate>.<mac>` for this exact request; `estimate` is '-' for a write with no upfront price. */
export function signConfirm(b: Bound, estimate: string, now = Date.now()): { confirmToken: string; expiresAt: string } {
  const nonce = randomBytes(16).toString('base64url');
  const exp = String(Math.floor(now / 1000) + CONFIRM_TTL_S);
  return { confirmToken: `${nonce}.${exp}.${estimate}.${macOf(b, estimate, nonce, exp).toString('base64url')}`, expiresAt: new Date(Number(exp) * 1000).toISOString() };
}

/** The nonce and estimate of a confirm token for this exact request, or why it is refused. The estimate holds a '.', so the parts are taken from both ends. */
export function readConfirm(token: string, b: Bound): { nonce: string; estimate: string } | 'confirm_invalid' | 'confirm_expired' {
  const parts = token.split('.');
  if (parts.length < 4) return 'confirm_invalid';
  const [nonce = '', exp = ''] = parts;
  const mac = Buffer.from(parts.at(-1)!, 'base64url');
  const estimate = parts.slice(2, -1).join('.');
  if (!/^[A-Za-z0-9_-]{22}$/.test(nonce) || !/^\d{1,12}$/.test(exp) || !/^(-|\d+\.\d{4})$/.test(estimate)) return 'confirm_invalid';
  const want = macOf(b, estimate, nonce, exp);
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return 'confirm_invalid';
  return Number(exp) * 1000 < Date.now() ? 'confirm_expired' : { nonce, estimate };
}

// shortcut: in memory, for the single cvs-web process; move to Postgres if the web runs 2+ processes.
/** The hits of the last minute per key (exported for tests). Only keys with a hit are kept. */
export const hits = new Map<string, number[]>();
/**
 * The failed-sign-in hits per client IP, apart from the token-keyed ones so a flood of bad tokens from new addresses cannot fill `hits`. When this map is
 * full a new address is not limited at all: token secrets are 256-bit, so the per-IP limit only trims noise and is not what stops a guess.
 */
export const failHits = new Map<string, number[]>();
/** Past this many keys a key not yet tracked waits: forgetting a tracked key would reset its limit, so a flood of new IPs cannot wash one out. */
export const MAX_RATE_KEYS = 50_000;
let swept = 0;
/**
 * Seconds to wait when `key` already had `max` hits in the last minute in `map`, else 0 (and, with `count`, records this one). A key new while MAX_RATE_KEYS
 * are tracked waits 60 s in `hits` and is let through unrecorded in `failHits`.
 */
export function limited(key: string, max: number, count = true, map = hits): number {
  const now = Date.now();
  // Swept at most every 5 s, so a flood of new keys costs one pass per 5 s, not one per request.
  if (now - swept >= 5_000) {
    swept = now;
    for (const m of [hits, failHits]) for (const [k, v] of m) if (!(v.at(-1)! > now - 60_000)) m.delete(k);
  }
  const known = map.get(key);
  if (!known && map.size >= MAX_RATE_KEYS) return map === failHits ? 0 : 60;
  const recent = (known ?? []).filter((t) => t > now - 60_000);
  if (recent.length >= max) {
    map.set(key, recent);
    return Math.max(1, Math.ceil((recent[0]! + 60_000 - now) / 1000));
  }
  if (count) recent.push(now);
  if (recent.length) map.set(key, recent);
  else map.delete(key);
  return 0;
}
/** The failed-sign-in key of a client IP: an IPv6 address by its /64 (one subscriber holds the whole /64), any other value as is. */
export function ipKey(ip: string): string {
  if (!ip.includes(':') || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip)) return ip.replace(/^::ffff:/i, '');
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
/** Why an Authorization header holds no CVS token, for the log only (never the value): what a misconfigured MCP client most often sends. */
export function headerProblem(header: string | null): string {
  if (header === null) return 'no_header';
  const value = /^bearer\b\s*(.*)$/i.exec(header)?.[1];
  if (value === undefined) return 'not_bearer';
  if (!value) return 'empty_token';
  if (value.startsWith('$') || value.includes('${')) return 'unexpanded_env';
  return 'not_cvs_token';
}
const tooMany = (seconds: number) => Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'X-Retry-After': String(seconds) } });

type Resolved = { session: RequestSession; error?: never } | { error: Response; session?: never } | null;

/**
 * The agent session of a request, an error, or null (not an agent request: the cookie session applies). An MCP tool call's session comes from agentContext
 * and only for a request in inProcessRequests that carries no cookie and no Authorization header; any other request ignores it. A `Bearer cvs_pat_` or `cvs_oat_` token is refused (401) when unknown, revoked, expired, its
 * owner banned, holding a temporary password, or no longer an active member of the token's (enabled) workspace. The token's workspace is used, never the cvs_ws cookie.
 */
export async function agentSession(request: Request): Promise<Resolved> {
  const authorization = request.headers.get('authorization');
  const store = agentContext.getStore();
  if (store) {
    if (request.headers.has('cookie') || authorization !== null) return { error: fail('ambiguous_credentials', 400) };
    if (inProcessRequests.has(request)) return { session: store };
  }
  const token = authorization?.match(BEARER)?.[1];
  if (!token) return null;
  if (process.env.CVS_AGENT_API === '0') return { error: fail('agent_api_off', 401) };
  // No CORS headers are sent, so a page of another origin cannot add Authorization; a request with both credentials is refused outright.
  if (SESSION_COOKIE.test(request.headers.get('cookie') ?? '')) return { error: fail('ambiguous_credentials', 400) };
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const failKey = `fail:${ipKey(ip)}`;
  const waitIp = limited(failKey, 20, false, failHits);
  if (waitIp) return { error: tooMany(waitIp) };
  const found = await lookup(token);
  if (typeof found === 'string') {
    limited(failKey, 20, true, failHits);
    console.warn(`agent.auth_fail ${JSON.stringify({ reason: found, ip })}`);
    return { error: fail('unauthenticated', 401) };
  }
  // A paid storyboard route's own jobs (at most 5 per step) are not new requests of the agent: a confirmed render must not lose clips to this limit.
  const wait = chargedRequests.has(request) ? 0 : limited(`req:${found.agent.tokenId}`, 120);
  if (wait) return { error: tooMany(wait) };
  const erpActor = await erpAdminActor(request, found);
  if (erpActor instanceof Response) return { error: erpActor };
  if (erpActor) found.agent = { ...found.agent, erpActor };
  await pool.query(`update api_tokens set last_used_at = now(), last_used_ip = $2 where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`, [
    found.agent.tokenId,
    ip,
  ]);
  return { session: { ...found, session: { ...found.session, ipAddress: ip, userAgent: request.headers.get('user-agent') } } };
}

/**
 * Whether `tokenId` is a designated ERP personal Video PAT. `CVS_ERP_PERSONAL_TOKEN_ID` holds one PAT ID, or several separated
 * by commas so each ERP environment's bridge (dev, prod) has its own credential for the same reserved account and workspace.
 */
export function isErpPersonalTokenId(tokenId: string | null | undefined): boolean {
  if (!tokenId) return false;
  return (process.env.CVS_ERP_PERSONAL_TOKEN_ID ?? '').split(',').some((id) => id.trim() === tokenId);
}

async function lookup(token: string): Promise<(RequestSession & { agent: AgentInfo }) | string> {
  const pat = PAT.exec(token);
  if (pat) {
    const found = await connection('t.secret_hash = $1 and t.id = $2', [sha256(token), pat[1]]);
    if (found !== 'unknown') return found;
    // A live connection's id with a wrong secret is a mistyped or truncated copy: show it in that connection's activity.
    const owner = (
      await pool.query<{ user_id: string }>(`select user_id from api_tokens where id = $1 and revoked_at is null and (expires_at is null or expires_at > now())`, [pat[1]])
    ).rows[0]?.user_id;
    if (!owner) return 'unknown';
    // At most 5 rows a minute per connection, also for a concurrent burst that passed the per-IP check together.
    if (!limited(`bad_secret:${pat[1]}`, 5, true, failHits)) await audit(pool, { actorId: owner, action: 'agent.refused', target: `api_token:${pat[1]}`, newValue: { reason: 'bad_secret' } });
    return 'bad_secret';
  }
  // An OAuth access token (lib/oauth.ts) names its connection; an expired one is as unknown.
  if (OAT.test(token)) return connection('t.id = (select a.api_token_id from oauth_access_tokens a where a.hash = $1 and a.expires_at > now())', [sha256(token)]);
  return 'unknown';
}

/** The session of connection `tokenId`, or why its owner may not use it now: what each OAuth refresh re-checks (lib/oauth.ts), on its transaction `q`. */
export const connectionSession = (tokenId: string, q: Queryable) => connection('t.id = $1', [tokenId], q);

/** The session of the connection `where` finds (`t` is api_tokens), or the reason it is refused: the same checks for a PAT, an access token and a refresh. */
async function connection(where: string, params: unknown[], q: Queryable = pool): Promise<(RequestSession & { agent: AgentInfo }) | string> {
  const r = (
    await q.query(
      `select t.id as token_id, t.kind, t.workspace_id, t.oauth_client_id, t.read_only, t.created_at as token_created_at, t.expires_at, t.revoked_at is not null as revoked,
              coalesce(t.expires_at <= now(), false) as expired, u.banned and (u.ban_expires is null or u.ban_expires > now()) as banned,
              u.id, u.email, u.name, u.role, u.email_verified, u.image, u.created_at, u.updated_at, u.team_id, u.must_change_password, u.can_edit_templates,
              u.system, u.outside_lark, u.can_impersonate, u.two_factor_enabled
         from api_tokens t join users u on u.id = t.user_id where ${where}`,
      params,
    )
  ).rows[0];
  if (!r) return 'unknown';
  if (r.revoked) return 'revoked';
  if (r.expired) return 'expired';
  if (r.banned) return 'banned';
  if (r.must_change_password) return 'password_change_required';
  const personalPat = r.id === ERP_PERSONAL_USER && r.workspace_id === ERP_PERSONAL_WORKSPACE &&
    r.kind === 'pat' && isErpPersonalTokenId(r.token_id) &&
    r.role === 'member' && r.system === false && r.read_only === false;
  if (r.id === ERP_PERSONAL_USER && !personalPat) return 'workspace';
  const workspace = await resolveWorkspace(r.id, r.workspace_id, null, q, personalPat);
  if (!workspace || workspace.workspaceId !== r.workspace_id) return 'workspace';
  if (personalPat) {
    if (workspace.workspaceRole !== 'member') return 'workspace';
    const { rows } = await q.query(
      'select exists (select 1 from workspace_members where workspace_id = $1 and user_id <> $2) as other',
      [ERP_PERSONAL_WORKSPACE, ERP_PERSONAL_USER],
    );
    if (rows[0]?.other !== false) return 'workspace';
  }
  return {
    user: {
      id: r.id, email: r.email, name: r.name, role: r.role, banned: false, banReason: null, banExpires: null, emailVerified: r.email_verified, image: r.image,
      createdAt: r.created_at, updatedAt: r.updated_at, teamId: r.team_id, mustChangePassword: false, canEditTemplates: r.can_edit_templates, system: r.system,
      outsideLark: r.outside_lark, canImpersonate: r.can_impersonate, twoFactorEnabled: r.two_factor_enabled,
    },
    session: {
      id: `agent:${r.token_id}`, userId: r.id, token: '', createdAt: r.token_created_at, updatedAt: r.token_created_at,
      expiresAt: r.expires_at ?? new Date(Date.now() + 3_600_000), ipAddress: null, userAgent: null, impersonatedBy: null,
    },
    workspace,
    agent: { tokenId: r.token_id, kind: r.kind, clientId: r.oauth_client_id, readOnly: r.read_only, via: 'bearer' },
  };
}

/** The body bytes of a request, read from a clone (the handler reads the original); null past MAX_CONFIRM_BODY. */
async function bodyBytes(request: Request): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.clone().body!.getReader();
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    seen += value.length;
    if (seen > MAX_CONFIRM_BODY) {
      // Not awaited: a cloned branch's cancel settles only once the original is canceled too.
      reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

/** What a 428 shows a human of the write: the top-level fields with short values. */
function summaryOf(bytes: Uint8Array): Record<string, unknown> {
  let body: unknown;
  try {
    body = bytes.length ? JSON.parse(Buffer.from(bytes).toString('utf8')) : {};
  } catch {
    return { bytes: bytes.length };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { body: typeof body === 'string' ? body.slice(0, 80) : Array.isArray(body) ? `[${body.length} items]` : body };
  return Object.fromEntries(
    Object.entries(body).slice(0, 20).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 80) : Array.isArray(v) ? `[${v.length} items]` : v && typeof v === 'object' ? '{...}' : v]),
  );
}

/**
 * The agent-only rules guard() applies once the session, its workspace and its role passed: an audit row for every Admin read; a read-only
 * connection's write refused (403 read_only, audited) unless it is a CONFIRM_EXEMPT read; for a write that is not CONFIRM_EXEMPT, a 428 with a confirm token bound to the method, path and body, then (resent with it) the nonce spent once; and an audit row for every
 * write that goes on to its handler. Null lets the request through.
 */
export async function agentGate(request: Request, session: RequestSession, workspaceId: string): Promise<Response | null> {
  const agent = session.agent!;
  const url = new URL(request.url);
  const { method } = request;
  const target = `api_token:${agent.tokenId}`;
  if (method === 'GET' || method === 'HEAD') {
    if (agent.erpActor || url.pathname.startsWith('/api/admin/')) await audit(pool, { actorId: session.user.id, action: 'agent.read', target, newValue: { method, path: url.pathname, workspaceId, via: agent.via, ...(agent.erpActor ? { erpActor: agent.erpActor } : {}) } });
    return null;
  }
  if (agent.readOnly && exempt(method, url.pathname)?.reason !== 'read') return agentRefused(session, request, 'read_only', 403);
  let nonce: string | null = request.headers.get(CONFIRM_HEADER)?.split('.')[0] ?? null; // a paid route checks its own confirm
  if (!confirmExempt(method, url.pathname)) {
    // The boundary changes on every send, so a multipart body could never match its confirm.
    if (/^multipart\/form-data/i.test(request.headers.get('content-type') ?? '')) return fail('multipart_not_confirmable', 415);
    const length = request.headers.get('content-length');
    if (Number(length) > MAX_CONFIRM_BODY || (length === null && request.headers.has('transfer-encoding'))) return fail('body_too_large_for_confirm', 413);
    const bytes = await bodyBytes(request);
    if (!bytes) return fail('body_too_large_for_confirm', 413);
    const bound = { tokenId: agent.tokenId, method, path: url.pathname + url.search, hash: bodyHash(bytes), erpActor: agent.erpActor };
    const header = request.headers.get(CONFIRM_HEADER);
    if (header === null) {
      const wait = limited(`dry:${agent.tokenId}`, 30);
      if (wait) return tooMany(wait);
      // A log line, not an audit row: a dry run is the first step of every write, and the confirmed write gets its agent.request row.
      console.info(`agent.dry_run ${JSON.stringify({ tokenId: agent.tokenId, method, path: url.pathname })}`);
      return Response.json({ error: 'confirm_required', method, path: bound.path, summary: summaryOf(bytes), ...signConfirm(bound, '-') }, { status: 428 });
    }
    const confirm = readConfirm(header, bound);
    if (typeof confirm === 'string') return agentRefused(session, request, confirm, 409);
    // Spent before the handler runs: a retry after a timeout gets confirm_used and must read the current state first.
    const spent = await pool.query(`insert into agent_confirms (nonce, api_token_id, method, path) values ($1, $2, $3, $4) on conflict do nothing`, [confirm.nonce, agent.tokenId, method, bound.path]);
    if (!spent.rowCount) return agentRefused(session, request, 'confirm_used', 409);
    nonce = confirm.nonce;
  }
  await audit(pool, { actorId: session.user.id, action: 'agent.request', target, newValue: { method, path: url.pathname, workspaceId, via: agent.via, ...(agent.erpActor ? { erpActor: agent.erpActor } : {}), nonce: nonce && /^[A-Za-z0-9_-]{22}$/.test(nonce) ? nonce : null } });
  return null;
}

/** A paid create's call as agentPrecheck read it: the request it binds, and the confirm it carried (null on a dry run). */
export type AgentCall = Bound & { confirm: { nonce: string; estimate: string } | null };

/** Set on a replayed answer, so the MCP tools can say the confirm was already used instead of reporting a new success. */
export const REPLAY_HEADER = 'x-cvs-replay';

/** The stored first answer of a nonce this connection spent, or 'confirm_used' for one a guard confirm spent; null when the nonce is new. */
async function replay(q: Queryable, nonce: string, tokenId: string): Promise<Response | 'confirm_used' | null> {
  const row = (await q.query('select result_status, result_body from agent_confirms where nonce = $1 and api_token_id = $2', [nonce, tokenId])).rows[0];
  if (!row) return null;
  return row.result_status === null ? 'confirm_used' : Response.json(row.result_body, { status: row.result_status, headers: { [REPLAY_HEADER]: '1' } });
}

/**
 * For a paid storyboard route about to refuse a confirmed call (its board changed, a cap filled) before its own agentCharge: the stored first answer when a
 * concurrent send of the same confirm spent it meanwhile, a 409 confirm_used for one a guard confirm spent, else null (the refusal stands). Read on `q` after
 * the route's lock was taken, so the winner, which spent the nonce in the transaction that held that lock, has committed it.
 */
export async function agentReplayed(q: Queryable, call: AgentCall | null): Promise<Response | null> {
  if (!call?.confirm) return null;
  const done = await replay(q, call.confirm.nonce, call.tokenId);
  return done === 'confirm_used' ? fail(done, 409) : done;
}

/**
 * The first step of a paid create (POST /api/jobs, /api/remakes, /api/analyses, /api/suggestions, the paid storyboard routes), before any estimate work: null
 * for a cookie session or a chargedRequests job; a 409 for a confirm token that does not match this request or has expired; the stored first answer when its
 * nonce was already spent (no new work); else the call to hand to agentCharge.
 */
export async function agentPrecheck(g: { session: RequestSession }, request: Request, body: unknown): Promise<AgentCall | Response | null> {
  const agent = g.session.agent;
  if (!agent || chargedRequests.has(request)) return null;
  const url = new URL(request.url);
  const bound = { tokenId: agent.tokenId, method: request.method, path: url.pathname + url.search, hash: sha256(canonicalJSON(body)).toString('hex') };
  const header = request.headers.get(CONFIRM_HEADER);
  if (header === null) return { ...bound, confirm: null };
  const confirm = readConfirm(header, bound);
  if (typeof confirm === 'string') return agentRefused(g.session, request, confirm, 409);
  const done = await replay(pool, confirm.nonce, agent.tokenId);
  if (done === 'confirm_used') return agentRefused(g.session, request, done, 409);
  return done ?? { ...bound, confirm };
}

/**
 * The last step of a paid create before its insert, in the route's transaction and after the route's own lock (so the lock order is the same everywhere):
 * takes the connection's lock, answers a dry run with 428, a confirm token for this estimate and the connection's spend this month (nothing is
 * written), refuses a confirm for another price (409 confirm_stale with a fresh token), and else spends the nonce with `result`, the answer the route
 * gives, to replay to a resend. Null goes on.
 */
export async function agentCharge(tx: Queryable, call: AgentCall | null, estimate: string | number | null, result: { status: number; body: unknown }): Promise<Response | null> {
  if (!call) return null;
  await tx.query(`select pg_advisory_xact_lock(hashtext('agent:' || $1))`, [call.tokenId]);
  // A concurrent send of the same confirm waited on the lock above: it answers the winner's result.
  const done = call.confirm && (await replay(tx, call.confirm.nonce, call.tokenId));
  if (done) return done === 'confirm_used' ? fail(done, 409) : done;
  const price = estimate === null ? '-' : Number(estimate).toFixed(4);
  const fresh = async (error: string) => ({ error, estimateUsd: price === '-' ? null : price, ...signConfirm(call, price), tokenMonth: { usedUsd: await tokenMonthSpend(tx, call.tokenId) } });
  if (!call.confirm) {
    const wait = limited(`dry:${call.tokenId}`, 30);
    return wait ? tooMany(wait) : Response.json(await fresh('confirm_required'), { status: 428 });
  }
  if (call.confirm.estimate !== price) return Response.json(await fresh('confirm_stale'), { status: 409 });
  const wait = limited(`paid:${call.tokenId}`, 10);
  if (wait) return tooMany(wait);
  await tx.query('insert into agent_confirms (nonce, api_token_id, method, path, result_status, result_body) values ($1, $2, $3, $4, $5, $6::jsonb)', [
    call.confirm.nonce,
    call.tokenId,
    call.method,
    call.path,
    result.status,
    JSON.stringify(result.body),
  ]);
  return null;
}
