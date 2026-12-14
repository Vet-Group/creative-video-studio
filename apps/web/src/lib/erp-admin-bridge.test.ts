import { createHash, createHmac, randomBytes } from 'node:crypto';
import { COMPANY_WORKSPACE_ID } from '@cvs/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERP_ADMIN_BRIDGE_USER_ID, erpAdminActor } from './erp-admin-bridge';

// agent-access builds the database pool on import, which connects only when asked: a placeholder URL is enough to read its deny set here.
process.env.DATABASE_URL ??= 'postgres://placeholder@127.0.0.1:1/placeholder';
process.env.BETTER_AUTH_SECRET ??= 'a'.repeat(64);
process.env.APP_URL ??= 'http://localhost';
const { agentBadPath, agentDenied } = await import('./agent-access');
import type { RequestSession } from './session';

const now = 1_800_000_000_000;
const key = randomBytes(32);
const admin = {
  user: { id: ERP_ADMIN_BRIDGE_USER_ID, role: 'admin' },
  workspace: { workspaceId: COMPANY_WORKSPACE_ID },
  agent: { tokenId: 'BridgeAdmin1', kind: 'pat', via: 'bearer' },
} as unknown as RequestSession;

function config() {
  vi.stubEnv('CVS_ERP_ADMIN_BRIDGE_KEY', key.toString('hex'));
  vi.stubEnv('CVS_ERP_ADMIN_BRIDGE_TOKEN_ID', 'BridgeAdmin1');
}

function signed(method: string, target: string, content = '', signedAt = now, signedTarget = target, signedBody = content) {
  const encoded = Buffer.from('sales.system@vet.test').toString('base64url');
  const timestamp = String(Math.floor(signedAt / 1000));
  const hash = createHash('sha256').update(signedBody).digest('hex');
  const signature = createHmac('sha256', key).update([timestamp, encoded, method, signedTarget, hash].join('\n')).digest('hex');
  return new Request(`https://video.test${target}`, {
    method,
    headers: { 'x-cvs-erp-admin': `${timestamp} ${encoded} ${signature}` },
    ...(content ? { body: content } : {}),
  });
}
afterEach(() => vi.unstubAllEnvs());

describe('ERP administrative bridge', () => {
  it('accepts the signed administrator and preserves the request body', async () => {
    config();
    const request = signed('PATCH', '/api/admin/teams/team-a', '{"name":"New name"}');
    expect(await erpAdminActor(request, admin, now)).toBe('sales.system@vet.test');
    expect(await request.json()).toEqual({ name: 'New name' });
  });

  it('accepts the credential proof produced by the Python ERP bridge', async () => {
    config();
    vi.stubEnv('CVS_ERP_ADMIN_BRIDGE_KEY', Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0')).join(''));
    const request = new Request('https://video.test/api/admin/teams?includeHidden=1', {
      headers: { 'x-cvs-erp-admin': '1800000000 cWEtZXJwQHZldC50ZXN0 e68212a4bc3670e38acd4dbbc219696dd839b19b9e866599eb38d6ed08a48a80' },
    });
    expect(await erpAdminActor(request, admin, now)).toBe('qa-erp@vet.test');
  });

  it('leaves regular identities alone and refuses an ERP actor signed on a member PAT', async () => {
    config();
    const member = { ...admin, agent: { ...admin.agent!, tokenId: 'member-token' }, user: { ...admin.user, id: 'ordinary-member', role: 'member' } };
    expect(await erpAdminActor(new Request('https://video.test/api/library'), member, now)).toBeNull();
    expect((await erpAdminActor(signed('GET', '/api/admin/apps'), member, now) as Response).status).toBe(403);
  });

  it('refuses the wrong workspace, user, native role, or any cookie', async () => {
    config();
    const url = '/api/admin/apps';
    for (const session of [
      { ...admin, workspace: { ...admin.workspace!, workspaceId: 'other' } },
      { ...admin, user: { ...admin.user, id: 'other-admin' } },
      { ...admin, user: { ...admin.user, role: 'member' } },
    ]) expect((await erpAdminActor(signed('GET', url), session, now) as Response).status).toBe(403);
    const cookie = signed('GET', url);
    cookie.headers.set('cookie', 'unrelated=value');
    expect((await erpAdminActor(cookie, admin, now) as Response).status).toBe(403);
  });

  it('accepts the signed administrator on the Library (read only)', async () => {
    config();
    expect(await erpAdminActor(signed('GET', '/api/library?system=1&store=s1'), admin, now)).toBe('sales.system@vet.test');
    for (const method of ['POST', 'DELETE']) expect((await erpAdminActor(signed(method, '/api/library?system=1'), admin, now) as Response).status).toBe(403);
    for (const path of ['/api/library/zip?ids=a', '/api/library/boards']) expect((await erpAdminActor(signed('GET', path), admin, now) as Response).status).toBe(403);
  });

  it('accepts the signed administrator on the read-only Admin pages ERP shows', async () => {
    config();
    for (const path of ['/api/admin/costs?from=2026-12-01&to=2026-12-13&real=0', '/api/admin/report?week=2026-12-07', '/api/admin/queues', '/api/admin/audit?offset=50&limit=50&action=team.create']) {
      expect(await erpAdminActor(signed('GET', path), admin, now)).toBe('sales.system@vet.test');
      expect((await erpAdminActor(signed('POST', path, '{}'), admin, now) as Response).status).toBe(403);
    }
    for (const path of ['/api/admin/costs/adjustments', '/api/admin/costs/jobs?month=2026-12', '/api/admin/costs/rates', '/api/admin/invoices', '/api/admin/rates/2026-12', '/api/admin/billing/close', '/api/admin/feedback/f1', '/api/admin/users', '/api/admin/users/u1', '/api/admin/users/u1/impersonate', '/api/admin/costs/detail/x', '/api/admin/usage/csv/x'])
      expect((await erpAdminActor(signed('GET', path), admin, now) as Response).status).toBe(403);
  });

  it('accepts the signed administrator on the other read-only Admin pages, with GET only', async () => {
    config();
    const reads = ['/api/admin/overview', '/api/admin/ratings', '/api/admin/workspaces', '/api/admin/settings', '/api/admin/usage?from=2026-12-01&to=2026-12-13&real=0',
      '/api/admin/usage/csv?from=2026-12-01&to=2026-12-13', '/api/admin/costs/detail?month=2026-12', '/api/admin/costs/balances', '/api/admin/costs/vertex?month=2026-12',
      '/api/admin/costs/summary?month=2026-12', '/api/admin/billing?month=2026-12', '/api/admin/billing/csv?month=2026-12&part=summary',
      '/api/admin/report/csv?week=2026-12-07', '/api/feedback?kind=bug&status=new&sort=top'];
    for (const path of reads) {
      expect(await erpAdminActor(signed('GET', path), admin, now), path).toBe('sales.system@vet.test');
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect((await erpAdminActor(signed(method, path, '{}'), admin, now) as Response).status, `${method} ${path}`).toBe(403);
      for (const method of ['HEAD', 'OPTIONS']) expect((await erpAdminActor(signed(method, path), admin, now) as Response).status, `${method} ${path}`).toBe(403);
      // What guard() would say to an agent: its deny set (DENY_ALL, bad paths) must not hide a page the bridge lists.
      expect(agentBadPath(path.split('?')[0]!), `bad path ${path}`).toBe(false);
      expect(agentDenied('GET', path.split('?')[0]!), `agent deny set ${path}`).toBe(false);
    }
    expect(agentDenied('GET', '/api/admin/users')).toBe(true);
  });

  it('accepts the four Video admin writes ERP makes, each only with its own body fields', async () => {
    config();
    const writes: [string, string, Record<string, unknown>][] = [
      ['PUT', '/api/admin/settings', { monthlyCapUsd: '100.0000', memberDailyClipCap: 20, featureCaps: [{ feature: 'storyboard', monthlyUsd: '5.0000' }], models: [{ id: 'm1', enabled: false }] }],
      ['POST', '/api/admin/costs/adjustments', { month: '2026-11', usd: '0.0001', note: 'kiểm' }],
      ['POST', '/api/admin/billing/close', { month: '2026-11' }],
      ['PATCH', '/api/admin/feedback/f1', { status: 'reviewing', adminNote: null }],
    ];
    for (const [method, path, body] of writes) expect(await erpAdminActor(signed(method, path, JSON.stringify(body)), admin, now), `${method} ${path}`).toBe('sales.system@vet.test');
    const refusedBodies: [string, string, string][] = [
      ['PUT', '/api/admin/settings', '{"vertexAccounts":[]}'],
      ['PUT', '/api/admin/settings', '{"byteplusPack":{"totalTokens":1}}'],
      ['PUT', '/api/admin/settings', '{"monthlyCapUsd":"1.0000","vertexAccounts":[]}'],
      ['PUT', '/api/admin/settings', '{}'],
      ['PUT', '/api/admin/settings', '[]'],
      ['PUT', '/api/admin/settings', 'not json'],
      ['POST', '/api/admin/costs/adjustments', '{"month":"2026-11","usd":"1","note":"x","ref":"manual-1"}'],
      ['POST', '/api/admin/billing/close', '{"month":"2026-11","reopen":true}'],
      ['PATCH', '/api/admin/feedback/f1', '{"status":"done","userId":"u1"}'],
      ['PATCH', '/api/admin/feedback/f1', '{}'],
    ];
    for (const [method, path, body] of refusedBodies) expect((await erpAdminActor(signed(method, path, body), admin, now) as Response).status, `${method} ${path} ${body}`).toBe(403);
    // Only the listed method on each path: reopening a month, invoices, rates, users and impersonation stay closed.
    const refused = [['DELETE', '/api/admin/billing/close'], ['PUT', '/api/admin/billing/close'], ['POST', '/api/admin/settings'], ['PATCH', '/api/admin/settings'], ['PUT', '/api/admin/costs/adjustments'],
      ['DELETE', '/api/admin/feedback/f1'], ['PUT', '/api/admin/feedback/f1'], ['PUT', '/api/admin/invoices'], ['PUT', '/api/admin/rates/2026-12'], ['PATCH', '/api/admin/users/u1'],
      ['POST', '/api/admin/users/u1/impersonate'], ['PATCH', '/api/admin/feedback/a%2Fb'], ['PATCH', '/api/admin/feedback/f1/x']] as const;
    for (const [method, path] of refused) expect((await erpAdminActor(signed(method, path, '{"status":"done"}'), admin, now) as Response).status, `${method} ${path}`).toBe(403);
    // guard() runs the agent deny set first: none of the four writes may hide behind it, and users still do.
    for (const [method, path] of writes.map(([m, p]) => [m, p] as const)) {
      expect(agentBadPath(path), `bad path ${path}`).toBe(false);
      expect(agentDenied(method, path), `agent deny set ${method} ${path}`).toBe(false);
    }
    for (const [method, path] of [['PATCH', '/api/admin/users/u1'], ['POST', '/api/admin/users/u1/impersonate'], ['GET', '/api/admin/users']] as const) expect(agentDenied(method, path), `${method} ${path}`).toBe(true);
  });

  it('accepts the signed administrator on the store list and the ERP store code, and nowhere else on stores', async () => {
    config();
    expect(await erpAdminActor(signed('GET', '/api/admin/stores?includeHidden=1'), admin, now)).toBe('sales.system@vet.test');
    expect(await erpAdminActor(signed('PUT', '/api/admin/stores/s1/erp-code', '{"erpCode":"A"}'), admin, now)).toBe('sales.system@vet.test');
    expect(await erpAdminActor(signed('DELETE', '/api/admin/stores/s1/erp-code'), admin, now)).toBe('sales.system@vet.test');
    const refused = [['POST', '/api/admin/stores'], ['PATCH', '/api/admin/stores/s1'], ['DELETE', '/api/admin/stores/s1'], ['GET', '/api/admin/stores/s1/erp-code'],
      ['PUT', '/api/admin/stores'], ['PUT', '/api/admin/stores/s1/erp-code/x'], ['PUT', '/api/admin/stores/a%2Fb/erp-code']] as const;
    for (const [method, path] of refused) expect((await erpAdminActor(signed(method, path), admin, now) as Response).status, `${method} ${path}`).toBe(403);
  });

  it.each(['/api/jobs', '/api/mcp', '/api/admin/users/u1', '/api/admin/workspaces/w1', '/api/admin/apps%2Fextra'])('denies the PAT outside its routes (%s)', async (path) => {
    config();
    expect((await erpAdminActor(signed('GET', path), admin, now) as Response).status).toBe(403);
  });

  it('rejects the wrong method, body, query, and stale signatures', async () => {
    config();
    const url = '/api/admin/teams/team-a';
    const cases = [signed('DELETE', url), signed('PATCH', url, '{}', now, url, '{"name":"expected"}'),
      signed('PATCH', url + '?mode=1', '{}', now, url), signed('PATCH', url, '{}', now - 61_000)];
    for (const request of cases) expect((await erpAdminActor(request, admin, now) as Response).status).toBe(403);
  });

  it('rejects all PATs of the reserved user when the configured ID is absent, wrong or rotated', async () => {
    config();
    const request = new Request('https://video.test/api/admin/teams');
    for (const tokenId of ['', 'WrongAdmin12', 'Replacement1']) {
      vi.stubEnv('CVS_ERP_ADMIN_BRIDGE_TOKEN_ID', tokenId);
      expect((await erpAdminActor(request, admin, now) as Response).status).toBe(403);
      expect((await erpAdminActor(signed('GET', '/api/admin/teams'), admin, now) as Response).status).toBe(403);
    }
  });

  it('rejects the PAT when the proof or secret is missing', async () => {
    config();
    expect((await erpAdminActor(new Request('https://video.test/api/admin/teams'), admin, now) as Response).status).toBe(403);
    vi.stubEnv('CVS_ERP_ADMIN_BRIDGE_KEY', '');
    expect((await erpAdminActor(signed('GET', '/api/admin/teams'), admin, now) as Response).status).toBe(403);
  });
});