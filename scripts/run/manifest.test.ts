import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { shouldRelaunch, writeLease } from './lease.ts';
import {
  approve, changedGuards, expireSteps, guardFiles, initManifest, parseCriteria, preapprovalValid, readManifest, readySteps, recordFailure, renewManifest,
  sha256, validate, vetAllowed, writeManifest, type Manifest,
} from './manifest.ts';
import { OPS_SENTENCE, OPS_VERBS } from './preapproval.ts';
import { sendLark } from './notify.ts';
import { skippedSteps } from './preflight.ts';
import { STEPS } from './steps.ts';
import { verify } from './verify.ts';

const SPECS = join(import.meta.dirname, '..', '..', '.omc', 'specs');
const pf = { checkedAt: '2026-10-23T00:00:00Z', results: [] };
const fresh = (skipped = new Map<string, string>()) => initManifest({ preflight: pf, skipped, criteria: [] });
const get = (m: Manifest, id: string) => m.steps.find((s) => s.id === id)!;
const tmp = () => mkdtempSync(join(tmpdir(), 'cvs-run-'));

describe('steps', () => {
  test('the results report waits for every other step', () => {
    const p1 = STEPS.find((s) => s.id === 'P.1')!;
    expect([...p1.deps].sort()).toEqual(STEPS.filter((s) => s.id !== 'P.1' && s.id !== 'A.2').map((s) => s.id).sort());
    expect(p1.soft).toEqual(p1.deps);
  });

  test('UI parity runs in the app worktree after D.1, and the deploy waits for it unless it is skipped', () => {
    const m7 = STEPS.find((s) => s.id === 'M.7')!;
    expect(m7).toMatchObject({ deps: ['D.1'], worktree: 'app' });
    const d5 = STEPS.find((s) => s.id === 'D.5')!;
    expect(d5.deps).toContain('M.7');
    expect(d5.soft).toContain('M.7');
  });

  test('the high-fidelity UI step runs in the app worktree and gates the deploy', () => {
    const m7b = STEPS.find((s) => s.id === 'M.7b')!;
    expect(m7b).toMatchObject({ deps: ['D.1'], worktree: 'app' });
    const d5 = STEPS.find((s) => s.id === 'D.5')!;
    expect(d5.deps).toContain('M.7b');
    expect(d5.soft).not.toContain('M.7b');
    expect(d5.gate).toEqual(['M.7b']);
  });

  test('a gate dep releases the deploy only when done, never when skipped or stuck', () => {
    const m = fresh();
    for (const s of m.steps) if (s.id !== 'D.5' && !s.id.startsWith('D.5-') && s.id !== 'P.1' && s.id !== 'A.2') s.status = 'done';
    const ready = () => readySteps(m).map((s) => s.id);
    for (const status of ['pending', 'doing', 'stuck', 'skipped'] as const) {
      get(m, 'M.7b').status = status;
      expect(ready(), status).not.toContain('D.5');
    }
    get(m, 'M.7b').status = 'done';
    expect(ready()).toContain('D.5');
    // A soft dep that ends skipped still releases the deploy.
    get(m, 'M.7').status = 'skipped';
    expect(ready()).toContain('D.5');
  });

  test('M.7b is ready once D.1 is done, whatever state B.3 is in, and a renewal drops its old B.3 dep', () => {
    const m = fresh();
    get(m, 'D.1').status = 'done';
    for (const status of ['pending', 'doing', 'stuck', 'skipped', 'done'] as const) {
      get(m, 'B.3').status = status;
      expect(readySteps(m).map((s) => s.id), status).toContain('M.7b');
      expect(readySteps(m).map((s) => s.id), status).not.toContain('D.5');
    }
    // A run manifest written before the change still lists B.3; renewal takes the deps from steps.ts.
    const old = fresh();
    Object.assign(get(old, 'M.7b'), { deps: ['D.1', 'B.3'], soft: ['B.3'], status: 'doing' });
    renewManifest(old, fresh());
    expect(get(old, 'M.7b')).toMatchObject({ deps: ['D.1'], soft: [], status: 'doing' });
    // B.3 still feeds the bake-off steps that need real images.
    expect(STEPS.filter((s) => s.deps.includes('B.3')).map((s) => s.id)).not.toContain('M.7b');
    expect(STEPS.some((s) => s.id !== 'M.7b' && s.deps.includes('B.3'))).toBe(true);
  });

  test('are topologically ordered with known deps', () => {
    const seen = new Set<string>();
    for (const s of STEPS) {
      for (const d of s.deps) expect(seen.has(d), `${s.id} -> ${d}`).toBe(true);
      seen.add(s.id);
    }
  });
});

describe('owner-closed steps', () => {
  const cli = (dir: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...args], { encoding: 'utf8', env: { ...process.env, CVS_RUN_DIR: dir } });

  // The owner's own terminal: no Claude Code markers.
  const owner = (dir: string, ...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CVS_RUN_DIR: dir };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    return spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...args], { encoding: 'utf8', env });
  };

  test('ops-approve takes only the exact sentence from the owner terminal; guard-check then lets a routine verb through, not another, and a changed guard halts only the others', { timeout: 30_000 }, () => {
    const dir = tmp();
    const m = fresh();
    approve(m, 'x', new Date('2026-10-01T00:00:00Z')); // long expired
    writeManifest(join(dir, 'manifest.json'), m);
    for (const marker of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
      const agent = spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'ops-approve', OPS_SENTENCE], { encoding: 'utf8', env: { ...process.env, CVS_RUN_DIR: dir, [marker]: '1' } });
      expect(agent.status, marker).toBe(2); // an agent session cannot sign for the owner
      expect(agent.stderr).toMatch(/terminal/);
    }
    expect(readManifest(join(dir, 'manifest.json')).ops).toBeUndefined();
    const wrong = owner(dir, 'ops-approve', 'Tôi cấp quyền tất cả');
    expect(wrong.status, wrong.stderr).toBe(2);
    expect(wrong.stderr).toContain(OPS_SENTENCE); // it shows the sentence to copy
    expect(readManifest(join(dir, 'manifest.json')).ops).toBeUndefined();

    const ok = owner(dir, 'ops-approve', ` ${OPS_SENTENCE.replace(/ /g, '  ')} `); // spacing is forgiven, as for the pre-approval
    expect(ok.status, ok.stderr).toBe(0);
    expect(readManifest(join(dir, 'manifest.json')).ops?.sentence).toBe(OPS_SENTENCE);
    expect(cli(dir, 'guard-check', '--verb', 'status').status).toBe(0);
    expect(cli(dir, 'guard-check', '--verb', 'deploy').status).toBe(0);
    const other = cli(dir, 'guard-check', '--verb', 'fetch-inputs');
    expect(other.status).toBe(4);
    expect(other.stderr).toMatch(/not a standing operations verb/);
    expect(cli(dir, 'guard-check').status).toBe(4); // the one-off key scripts pass no verb: they still need the run's approval

    const saved = readManifest(join(dir, 'manifest.json'));
    saved.guardHashes['scripts/run/vet.sh'] = '0'.repeat(64);
    writeManifest(join(dir, 'manifest.json'), saved);
    // A changed guard file no longer halts the standing verbs (owner, 2026-12-05); it still halts the rest, which need the run's approval.
    expect(cli(dir, 'guard-check', '--verb', 'status').status).toBe(0);
    expect(cli(dir, 'guard-check', '--verb', 'deploy').status).toBe(0);
    const halted = cli(dir, 'guard-check', '--verb', 'fetch-inputs');
    expect(halted.status).toBe(3);
    expect(halted.stderr).toMatch(/HARD STOP 2/);
    expect(cli(dir, 'guard-check').status).toBe(3);
    // A change to what defines the permission (here the verb list) halts even the standing verbs, so an agent cannot widen it and run.
    saved.guardHashes['scripts/run/preapproval.ts'] = '0'.repeat(64);
    writeManifest(join(dir, 'manifest.json'), saved);
    const widened = cli(dir, 'guard-check', '--verb', 'status');
    expect(widened.status).toBe(3);
    expect(widened.stderr).toMatch(/HARD STOP 2: guard files changed: scripts\/run\/preapproval\.ts$/m);

    expect(owner(dir, 'ops-approve', OPS_SENTENCE).status).toBe(0);
    expect(cli(dir, 'ops-revoke').status).toBe(0); // revoking needs no owner terminal
    expect(readManifest(join(dir, 'manifest.json')).ops).toBeUndefined();
    expect(cli(dir, 'guard-check', '--verb', 'status').status).toBe(4);
  });

  test('done and skip refuse M.7b without the owner words, and keep them as a note when given', () => {
    const dir = tmp();
    const m = fresh();
    get(m, 'M.7b').status = 'doing';
    writeManifest(join(dir, 'manifest.json'), m);
    const ci = JSON.stringify([{ kind: 'ci', repo: 'Vet-Group/creative-video-studio', sha: 'a'.repeat(40) }]);
    for (const args of [['done', 'M.7b', '--evidence', ci], ['skip', 'M.7b', 'merged']]) {
      const r = cli(dir, ...args);
      expect(r.status, r.stderr).toBe(2);
      expect(r.stderr).toMatch(/owner/);
      expect(get(readManifest(join(dir, 'manifest.json')), 'M.7b').status).toBe('doing');
    }
    const r = cli(dir, 'done', 'M.7b', '--evidence', ci, '--owner', 'C4 accepted on revision abc');
    expect(r.status, r.stderr).toBe(0);
    const s = get(readManifest(join(dir, 'manifest.json')), 'M.7b');
    expect(s.status).toBe('done');
    expect(s.evidence).toContainEqual({ kind: 'note', text: 'owner: C4 accepted on revision abc' });
    get(m, 'M.7b').status = 'doing';
    writeManifest(join(dir, 'manifest.json'), m);
    const k = cli(dir, 'skip', 'M.7b', 'deploy', 'later', '--owner', 'skip M.7b, deploy later');
    expect(k.status, k.stderr).toBe(0);
    const sk = get(readManifest(join(dir, 'manifest.json')), 'M.7b');
    expect([sk.status, sk.reason]).toEqual(['skipped', 'deploy later']);
    expect(sk.evidence).toContainEqual({ kind: 'note', text: 'owner: skip M.7b, deploy later' });
    expect(STEPS.filter((d) => d.ownerDone).map((d) => d.id)).toEqual(['M.7b']);
  });
});

describe('manifest', () => {
  test('a missing ssh item skips its steps and their hard dependents, not soft ones', () => {
    const m = fresh(skippedSteps([{ id: 'ssh', status: 'SAI', note: '' }]));
    expect(get(m, 'D.5').status).toBe('skipped');
    expect(get(m, 'D.5-hostname').reason).toBe('dependency D.5 skipped');
    expect(get(m, 'M.6').status).toBe('pending'); // B.6 is a soft dep: M.6 ships models disabled
    expect(get(m, 'D.4').status).toBe('pending');
    expect(get(m, 'P.1').status).toBe('pending');
  });

  test('done without evidence, or skipped without a reason, is invalid', () => {
    const m = fresh();
    get(m, 'A.0').status = 'done';
    get(m, 'P.0').status = 'skipped';
    expect(validate(m)).toEqual(['A.0: done without evidence', 'P.0: skipped without a reason']);
    get(m, 'A.0').evidence.push({ kind: 'note', text: 'trust me' });
    expect(validate(m)[0]).toBe('A.0: done without evidence');
  });

  test('ready steps need all deps done or skipped', () => {
    const m = fresh();
    expect(readySteps(m).map((s) => s.id)).toEqual(['A.0', 'P.0']);
    get(m, 'A.0').status = 'done';
    get(m, 'P.0').status = 'skipped';
    expect(readySteps(m).map((s) => s.id)).toEqual(['R.1']);
  });

  test('the third failure makes the step stuck', () => {
    const s = get(fresh(), 'R.2');
    recordFailure(s, 'a');
    recordFailure(s, 'b');
    expect(s.status).toBe('pending');
    recordFailure(s, 'c');
    expect(s.status).toBe('stuck');
    expect(s.attempts).toBe(3);
  });

  test('a doing step past its timeout becomes stuck', () => {
    const m = fresh();
    Object.assign(get(m, 'A.0'), { status: 'doing', startedAt: '2026-10-23T00:00:00Z' });
    expect(expireSteps(m, new Date('2026-10-23T00:59:00Z'))).toEqual([]);
    expect(expireSteps(m, new Date('2026-10-23T01:01:00Z'))).toEqual(['A.0']);
  });

  test('renewal adds steps new to the plan and re-opens preflight skips that are now ready', () => {
    const old = fresh(new Map([['D.5-lark', 'preflight lark-app: THIẾU']]));
    old.steps = old.steps.filter((s) => s.id !== 'D.5-google');
    get(old, 'M.1').status = 'doing';
    renewManifest(old, fresh(new Map([['D.5-google', 'preflight google-app: THIẾU']])));
    expect(get(old, 'D.5-lark').status).toBe('pending');
    expect(get(old, 'D.5-google').status).toBe('skipped');
    expect(get(old, 'M.1').status).toBe('doing');
    expect(old.steps.map((s) => s.id)).toEqual(fresh().steps.map((s) => s.id));
  });

  test('pre-approval expires after 14 days', () => {
    const m = fresh();
    approve(m, 'x', new Date('2026-10-23T00:00:00Z'));
    expect(preapprovalValid(m, new Date('2026-11-05T23:00:00Z'))).toBe(true);
    expect(preapprovalValid(m, new Date('2026-11-06T00:00:01Z'))).toBe(false);
  });

  test('the standing operations permission never expires but opens only deploy, status, backup and drill', () => {
    const m = fresh();
    approve(m, 'x', new Date('2026-10-23T00:00:00Z'));
    const later = new Date('2027-06-01T00:00:00Z');
    expect(vetAllowed(m, later, 'status')).toBe(false); // the run's approval ran out and there is no standing one yet
    m.ops = { sentence: OPS_SENTENCE, at: '2026-11-02T00:00:00Z' };
    for (const v of OPS_VERBS) expect(vetAllowed(m, later, v), v).toBe(true);
    for (const v of ['check', 'sample-neighbours', 'fetch-inputs', 'uninstall', undefined]) expect(vetAllowed(m, later, v), String(v)).toBe(false);
    expect(vetAllowed(m, new Date('2026-10-30T00:00:00Z'), 'fetch-inputs')).toBe(true); // a live run approval still opens every verb
    m.ops = { sentence: 'Tôi cấp mọi quyền', at: '2026-11-02T00:00:00Z' }; // a hand-edited manifest
    expect(vetAllowed(m, later, 'status')).toBe(false);
  });

  test('writes atomically, keeps 20 history versions and refuses an invalid manifest', () => {
    const dir = tmp();
    const path = join(dir, 'manifest.json');
    const m = fresh();
    for (let i = 0; i < 25; i++) writeManifest(path, m, new Date(Date.UTC(2026, 9, 23, 0, 0, i)));
    expect(readdirSync(join(dir, 'history'))).toHaveLength(20);
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    get(m, 'A.0').status = 'done';
    expect(() => writeManifest(path, m)).toThrow(/done without evidence/);
    expect(readManifest(path).steps[0]!.status).toBe('pending');
  });

  test('criteria parse from unchecked numbered items only', () => {
    const md = ['- [ ] 1. First.', '- [x] 2. Done already.', '- [ ] 3. Third.', 'not a criterion'].join('\n');
    expect(parseCriteria('base', md).map((c) => c.id)).toEqual(['base-1', 'base-3']);
  });

  // The specs live in the local planning folder, which is not in Git, so CI skips this one.
  test.skipIf(!existsSync(SPECS))('the three specs yield 71 criteria', () => {
    const n = ['deep-interview-creative-video-studio.md', 'deep-interview-cvs-cost-attribution.md', 'deep-interview-cvs-autonomous-run.md'].map(
      (f) => parseCriteria('x', readFileSync(join(SPECS, f), 'utf8')).length,
    );
    expect(n).toEqual([33, 18, 20]);
  });

  test('a changed guard file is detected', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'g'), 'a');
    const m = { ...fresh(), guardHashes: { g: sha256(join(dir, 'g')) } };
    expect(changedGuards(m, dir)).toEqual([]);
    writeFileSync(join(dir, 'g'), 'b');
    expect(changedGuards(m, dir)).toEqual(['g']);
  });
});

describe('lease and watchdog', () => {
  const now = new Date('2026-10-23T02:00:00Z');
  const lease = { pid: 42, startedAt: '2026-10-23T00:00:00.000Z' };
  const stale = '2026-10-23T01:00:00Z';

  test('relaunch only on a stale heartbeat with a dead or reused lease', () => {
    expect(shouldRelaunch({ heartbeat: '2026-10-23T01:30:00Z', lease, procStartedAt: null, now, finished: false }).relaunch).toBe(false);
    expect(shouldRelaunch({ heartbeat: stale, lease, procStartedAt: null, now, finished: false })).toEqual({ relaunch: true, why: 'leased process gone' });
    expect(shouldRelaunch({ heartbeat: stale, lease, procStartedAt: lease.startedAt, now, finished: false }).relaunch).toBe(false);
    expect(shouldRelaunch({ heartbeat: stale, lease, procStartedAt: '2026-10-23T01:59:00Z', now, finished: false }).why).toBe('PID reused by another process');
    expect(shouldRelaunch({ heartbeat: stale, lease: null, procStartedAt: null, now, finished: true }).relaunch).toBe(false);
  });

  test('a second lease is refused unless the relay forces it', () => {
    const path = join(tmp(), 'conductor.lock');
    writeLease(path, lease);
    expect(() => writeLease(path, lease)).toThrow();
    writeLease(path, { ...lease, pid: 43 }, true);
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(43);
  });
});

describe('notify and verify', () => {
  test('Lark goes to the owner only', async () => {
    const calls: string[][] = [];
    const m = { ...fresh(), ownerOpenId: 'ou_owner' };
    const run = async (_c: string, a: string[]) => (calls.push(a), { code: 0 });
    expect(await sendLark(m, 'hi', run)).toBe(true);
    await expect(sendLark(m, 'hi', run, 'ou_boss')).rejects.toThrow(/owner only/);
    expect(calls).toHaveLength(1);
  });

  test('verify rejects a failing CI link, a changed file, a bad log and open criteria', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'out.txt'), 'x');
    writeFileSync(join(dir, 'run.log'), 'ok\nEXIT 1\n');
    const m = fresh();
    m.criteria = [{ id: 'base-1', text: 't', status: 'open', evidence: [] }];
    Object.assign(get(m, 'A.0'), { status: 'done', evidence: [{ kind: 'ci', repo: 'r', sha: 'abcdef1' }] });
    Object.assign(get(m, 'P.0'), { status: 'done', evidence: [{ kind: 'file', path: 'out.txt', sha256: 'wrong' }] });
    Object.assign(get(m, 'R.1'), { status: 'done', evidence: [{ kind: 'log', path: 'run.log', exitCode: 0 }] });
    const { errors } = await verify(m, dir, async () => 'failure');
    expect(errors).toEqual([
      'A.0: CI on abcdef1 is failure',
      'P.0: out.txt changed since it was recorded',
      'R.1: run.log does not end with EXIT 0',
      'base-1: still open',
    ]);
  });

  test('verify reads file evidence at an absolute path as is', async () => {
    const dir = tmp();
    const outside = join(tmp(), 'inputs.json');
    writeFileSync(outside, 'x');
    const m = fresh();
    m.criteria = [];
    Object.assign(get(m, 'P.0'), { status: 'done', evidence: [{ kind: 'file', path: outside, sha256: sha256(outside) }] });
    expect((await verify(m, dir, async () => 'success')).errors).toEqual([]);
  });
});

test('guard files: committed list plus the local list entries that exist', () => {
  const root = tmp();
  mkdirSync(join(root, 'scripts/run'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'kit.json'), '{}');
  writeFileSync(join(root, 'scripts/run/local-guards.txt'), '# comment\nkit.json\nmissing.json\n');
  expect(guardFiles(root).sort()).toEqual(['kit.json', 'package.json', 'scripts/run/local-guards.txt']);
});
