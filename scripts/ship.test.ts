import { readFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { appSlugs, canSkipCi, CARD_ART_SCRIPT, checkPr, ciVerdict, IN_FLIGHT_SQL, missingCardArt, parseInFlight, parseStatus, prsFromLog, ship, ShipError, summaryLine, TERMINAL, type Deps, type Options } from './ship-logic.ts';

const HEAD = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
const MAIN = 'c'.repeat(40);
const PREV = '9'.repeat(40);
const DESC = 'd'.repeat(40);
const T1 = '1'.repeat(40);
const T2 = '2'.repeat(40);
const pr = (over: Record<string, unknown> = {}, checks: unknown[] = [{ __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS' }]) =>
  JSON.stringify({ state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', headRefOid: HEAD, headRefName: 'feat/x', statusCheckRollup: checks, ...over });

describe('checkPr', () => {
  test('accepts green and skipped checks', () => {
    const checks = [
      { __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'E2E shard', status: 'COMPLETED', conclusion: 'SKIPPED' },
      { __typename: 'StatusContext', context: 'legacy', state: 'SUCCESS' },
    ];
    expect(checkPr(pr({}, checks))).toEqual({ ok: true, head: HEAD, branch: 'feat/x' });
  });

  test.each([
    ['closed', { state: 'MERGED' }, undefined, true],
    ['draft', { isDraft: true }, undefined, false],
    ['conflicting', { mergeable: 'CONFLICTING' }, undefined, true],
    ['mergeability unknown', { mergeable: 'UNKNOWN' }, undefined, false],
    ['a failed check', {}, [{ __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: 'FAILURE' }], true],
    ['a cancelled check', {}, [{ __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: 'CANCELLED' }], true],
    ['a running check', {}, [{ __typename: 'CheckRun', name: 'CI', status: 'IN_PROGRESS', conclusion: '' }], false],
    ['a pending status', {}, [{ __typename: 'StatusContext', context: 's', state: 'PENDING' }], false],
    ['no checks', {}, [], false],
  ])('refuses %s (fatal: %s)', (_name, over, checks, fatal) => {
    const v = checkPr(checks === undefined ? pr(over) : pr(over, checks));
    expect(v).toMatchObject({ ok: false, fatal });
  });

  test('refuses output that is not JSON', () => {
    expect(checkPr('nope')).toMatchObject({ ok: false, fatal: true });
  });
});

describe('ciVerdict', () => {
  const run = (name: string, status: string, conclusion = '') => ({ name, status, conclusion });
  test.each([
    [[run('CI', 'completed', 'success'), run('E2E', 'completed', 'skipped')], 'success'],
    [[run('CI', 'completed', 'success'), run('E2E', 'in_progress')], 'pending'],
    [[run('CI', 'completed', 'success')], 'pending'],
    [[run('CI', 'completed', 'failure'), run('E2E', 'in_progress')], 'failure'],
    [[run('CI', 'completed', 'success'), run('E2E', 'completed', 'cancelled')], 'failure'],
    [[run('lockfile', 'completed', 'failure'), run('CI', 'completed', 'success'), run('E2E', 'completed', 'success')], 'success'],
    // A commit the merge queue landed: the push runs (newest) follow the merge_group runs.
    [[run('E2E', 'in_progress'), run('CI', 'completed', 'success'), run('E2E', 'completed', 'success'), run('CI', 'completed', 'success')], 'success'],
    [[run('E2E', 'in_progress'), run('CI', 'completed', 'success'), run('E2E', 'completed', 'failure'), run('CI', 'completed', 'success')], 'pending'],
  ])('%j is %s', (runs, state) => {
    expect(ciVerdict(JSON.stringify(runs)).state).toBe(state);
  });
});

test('prsFromLog lists the PR numbers oldest first and skips other subjects', () => {
  const log = ['Add b (#12)', 'Direct push without a number', 'Add a (#10) ', 'Fix (#7) (#9)'].join('\n');
  expect(prsFromLog(log)).toEqual([9, 10, 12]);
  expect(prsFromLog('')).toEqual([]);
  expect(summaryLine(MERGE, [10, 12])).toBe(`deployed ${'b'.repeat(8)} (#10, #12), verified`);
  expect(summaryLine(MERGE, [])).toBe(`deployed ${'b'.repeat(8)} (no PRs), verified`);
});

test('parseInFlight reads psql output', () => {
  expect(parseInFlight('2|0|1\n')).toEqual({ jobs: 2, analyses: 0, remakes: 1, total: 3 });
  expect(parseInFlight('0|0|0')?.total).toBe(0);
  expect(parseInFlight('psql: error')).toBeNull();
});

test('parseStatus reads the commit and the unit states', () => {
  const out = [
    'commit 1a2b3c4',
    'web build .next-1; on disk: .next-1',
    'cvs-web.service loaded active running CVS web',
    'cvs-tunnel.service loaded active running tunnel',
    'cvs-worker.service loaded failed failed CVS worker',
  ].join('\n');
  expect(parseStatus(out)).toEqual({ commit: '1a2b3c4', active: { 'cvs-web.service': true, 'cvs-worker.service': false } });
  expect(parseStatus('commit ?').commit).toBeNull();
});

test('canSkipCi only when both trees are the same real tree', () => {
  const tree = 'd'.repeat(40);
  expect(canSkipCi(tree, tree)).toBe(true);
  expect(canSkipCi(tree, 'e'.repeat(40))).toBe(false);
  expect(canSkipCi('', '')).toBe(false);
});

describe('terminal statuses', () => {
  const schema = readFileSync(join(import.meta.dirname, '../packages/db/src/schema.ts'), 'utf8');
  const list = (name: string) => [...new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(schema)![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
  // A status the code adds later must not silently count as finished: every non-terminal one is a known in-flight state.
  test('match the schema', () => {
    expect(list('JOB_STATUSES').filter((s) => !TERMINAL.jobs.includes(s))).toEqual(['queued', 'submitting', 'running']);
    expect(list('ANALYSIS_STATUSES').filter((s) => !TERMINAL.analyses.includes(s))).toEqual(['queued', 'running']);
    expect(list('REMAKE_STATUSES').filter((s) => !TERMINAL.remakes.includes(s))).toEqual(['queued', 'running']);
    for (const [k, v] of Object.entries(TERMINAL)) for (const s of v) expect(list(`${k === 'jobs' ? 'JOB' : k === 'analyses' ? 'ANALYSIS' : 'REMAKE'}_STATUSES`)).toContain(s);
  });
});

// A scripted command runner: the first handler whose pattern matches "cmd args" answers; every call is recorded.
function harness(handlers: [RegExp, (call: string) => Partial<{ code: number; stdout: string; stderr: string }>][], opts: Partial<Options> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  let clock = Date.parse('2026-11-28T10:00:00Z');
  const deps: Deps = {
    run: (cmd, args) => {
      const call = `${cmd} ${args.join(' ')}`;
      calls.push(call);
      const h = handlers.find(([re]) => re.test(call));
      return { code: 0, stdout: '', stderr: '', ...(h ? h[1](call) : { code: 1, stderr: `unscripted: ${call}` }) };
    },
    sleep: async (ms) => void (clock += ms),
    now: () => new Date(clock),
    log: (l) => logs.push(l),
    env: {},
    root: '/repo',
  };
  const options: Options = { pr: null, dryRun: false, waitIdleMin: 20, watch: false, ...opts };
  return { calls, logs, run: () => ship(options, deps) };
}
const ok = (stdout = '') => () => ({ stdout });
const green = [{ name: 'CI', status: 'completed', conclusion: 'success' }, { name: 'E2E', status: 'completed', conclusion: 'skipped' }];
const statusOut = (sha: string) => `commit ${sha}\ncvs-web.service loaded active running web\ncvs-worker.service loaded active running worker\n`;
const statusSeq = (after = MERGE.slice(0, 7)) => {
  let n = 0;
  return () => ({ stdout: statusOut(n++ ? after : '1234567') });
};
/** `git merge-base --is-ancestor A D` succeeds only for the listed pairs. */
const ancestry = (pairs: [string, string][]) => (call: string) => ({ code: pairs.some(([a, dd]) => call.endsWith(` ${a} ${dd}`)) ? 0 : 1 });
const prod = [
  [/ssh .*psql/, ok('0|0|0')],
  [/vet\.sh status/, ok(statusOut('1234567'))],
  [/git -C \/repo log/, ok('Add b (#12)\nAdd a (#11)\n')],
  [/rev-parse --verify 1234567/, ok(PREV)],
] as [RegExp, () => object][];
const readback = [
  [/vet\.sh (backup|deploy)/, ok()],
  [/^curl .*\/login/, ok('200')],
  [/ssh .*curl/, ok('200')],
  [/ssh .*journalctl/, ok('3\n')],
  [/rev-parse --verify b{7}\^/, ok(MERGE)],
  [/merge-base --is-ancestor/, ancestry([[MERGE, MERGE]])],
] as [RegExp, () => object][];
/** The merge state `gh api graphql` returns after `gh pr merge`. */
const prState = (state: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ data: { repository: { pullRequest: { state, mergeCommit: state === 'MERGED' ? { oid: MERGE } : null, mergeQueueEntry: null, autoMergeRequest: null, ...over } } } });
const merged = (head = HEAD, mergeTree = T1, headTree = T1) =>
  [
    [/gh pr view 5 .*statusCheckRollup/, ok(pr({ headRefOid: head }))],
    [/gh pr merge 5/, ok()],
    [/gh api -X DELETE/, ok()],
    [/gh api graphql/, ok(prState('MERGED'))],
    [/git -C \/repo fetch/, ok()],
    [/rev-parse origin\/main/, ok(MAIN)],
    [new RegExp(`rev-parse ${MERGE}\\^\\{tree\\}`), ok(mergeTree)],
    [new RegExp(`rev-parse ${head}\\^\\{tree\\}`), ok(headTree)],
  ] as [RegExp, () => object][];
const names = (calls: string[]) => calls.filter((c) => /gh pr merge|vet\.sh (backup|deploy)/.test(c));

describe('ship when main moved', () => {
  const setup = (after: string, extra: [RegExp, (call: string) => object][], opts: Partial<Options> = { pr: 5 }) =>
    harness([...extra, ...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq(after)], ...prod.slice(2), ...readback], opts);

  test('accepts prod running a descendant of the target and lists the PRs up to it', async () => {
    const h = setup('ddddddd', [[/rev-parse --verify d{7}/, ok(DESC)], [/merge-base --is-ancestor/, ancestry([[MERGE, DESC]])]]);
    expect(await h.run()).toBe(`deployed ${'d'.repeat(8)} (#11, #12), verified`);
    expect(h.calls).toContain(`git -C /repo log --format=%s 1234567..${DESC}`);
    expect(h.logs.join('\n')).toContain('a descendant of');
  });

  test('refuses prod running a commit that does not contain the target', async () => {
    const h = setup('ddddddd', [[/rev-parse --verify d{7}/, ok(DESC)], [/merge-base --is-ancestor/, ancestry([])]]);
    await expect(h.run()).rejects.toThrow(/not bbbbbbbb or a descendant/);
  });

  test('skips the deploy when prod already contains the target', async () => {
    const h = harness([[/merge-base --is-ancestor/, ancestry([[MAIN, PREV]])], [/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(green))], ...prod, ...readback]);
    expect(await h.run()).toContain('nothing to ship');
    expect(names(h.calls)).toEqual([]);
  });
});

describe('ship', () => {
  test('dry run with no PR reads prod and changes nothing', async () => {
    const h = harness([[/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(green))], ...prod], { dryRun: true });
    expect(await h.run()).toContain('would ship (#11, #12)');
    expect(names(h.calls)).toEqual([]);
    expect(h.calls.some((c) => c.includes(IN_FLIGHT_SQL.slice(0, 40)))).toBe(true);
  });

  test('a PR whose mergeability is still UNKNOWN is read again, then merged', async () => {
    let reads = 0;
    const view: [RegExp, () => object] = [/gh pr view 5 .*statusCheckRollup/, () => ({ stdout: pr({ mergeable: reads++ < 2 ? 'UNKNOWN' : 'MERGEABLE' }) })];
    const h = harness([view, ...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    expect(await h.run()).toBe(`deployed ${'b'.repeat(8)} (#11, #12), verified`);
    expect(reads).toBe(3);
    expect(h.logs.join('\n')).toContain('mergeability not computed yet');
  });

  test('a PR that stays UNKNOWN fails after six more reads, and a CONFLICTING one at once', async () => {
    for (const [mergeable, views] of [['UNKNOWN', 7], ['CONFLICTING', 1]] as const) {
      const h = harness([[/gh pr view 5 .*statusCheckRollup/, ok(pr({ mergeable }))]], { pr: 5 });
      await expect(h.run()).rejects.toThrow(`not mergeable (${mergeable})`);
      expect(h.calls.filter((c) => c.startsWith('gh pr view 5'))).toHaveLength(views);
      expect(names(h.calls)).toEqual([]);
    }
  });

  test("the local /login probe writes to the OS null device, not '/dev/null'", async () => {
    const h = harness([...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    await h.run();
    const probe = h.calls.find((c) => c.startsWith('curl '))!;
    expect(probe).toContain(` -o ${devNull} `);
    expect(devNull === '/dev/null' || !probe.includes('/dev/null')).toBe(true);
  });

  test('a fetch that loses the race for the ref to another session is run once more; a second failure stops the ship', async () => {
    const lost = { code: 1, stderr: "error: cannot lock ref 'refs/remotes/origin/main'" };
    const flow = (failures: number) => {
      let n = 0;
      return harness([[/git -C \/repo fetch origin --quiet$/, () => (n++ < failures ? lost : {})], ...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    };
    expect(await flow(1).run()).toBe(`deployed ${'b'.repeat(8)} (#11, #12), verified`);
    await expect(flow(2).run()).rejects.toThrow('git fetch failed: error: cannot lock ref');
  });

  test('a PR whose merge tree equals its head tree skips CI and deploys', async () => {
    const h = harness([...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    expect(await h.run()).toBe(`deployed ${'b'.repeat(8)} (#11, #12), verified`);
    expect(names(h.calls)).toEqual(['gh pr merge 5 --repo Vet-Group/creative-video-studio --squash --match-head-commit ' + HEAD, 'bash /repo/scripts/run/vet.sh backup', `bash /repo/scripts/run/vet.sh deploy ${MERGE}`]);
    expect(h.calls.some((c) => c.startsWith('gh run list'))).toBe(false);
    expect(h.calls).toContain('gh api -X DELETE repos/Vet-Group/creative-video-studio/git/refs/heads/feat/x');
    expect(h.calls.filter((c) => c.startsWith('gh api graphql'))).toHaveLength(1);
    expect(h.logs.join('\n')).toContain('step 3: skipped');
  });

  test('a PR held by the merge queue is polled until merged, and its branch is deleted only then', async () => {
    // Auto-merge, then the queue, then one read racing the merge (no entry, not yet MERGED), which is not taken for a drop.
    const states = [prState('OPEN', { autoMergeRequest: { enabledAt: 'x' } }), prState('OPEN', { mergeQueueEntry: { state: 'AWAITING_CHECKS' } }), prState('OPEN'), prState('MERGED')];
    let polls = 0;
    const h = harness([[/gh api graphql/, () => ({ stdout: states[polls++]! })], ...merged(), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    expect(await h.run()).toBe(`deployed ${'b'.repeat(8)} (#11, #12), verified`);
    expect(polls).toBe(4);
    const lastPoll = h.calls.findLastIndex((c) => c.startsWith('gh api graphql'));
    expect(h.calls.findIndex((c) => c.startsWith('gh api -X DELETE'))).toBe(lastPoll + 1);
    expect(h.calls[lastPoll]).toContain('number=5');
    expect(h.logs.join('\n')).toContain('in the merge queue (AWAITING_CHECKS)');
  });

  test.each([
    ['dropped from the queue', [prState('OPEN'), prState('OPEN')], /neither in the merge queue nor set to auto-merge/],
    ['closed', [prState('OPEN', { mergeQueueEntry: { state: 'QUEUED' } }), prState('CLOSED')], /the PR is CLOSED/],
  ])('a PR %s fails and keeps its branch', async (_name, states, error) => {
    let polls = 0;
    const h = harness([[/gh api graphql/, () => ({ stdout: states[polls++]! })], ...merged()], { pr: 5 });
    await expect(h.run()).rejects.toThrow(error);
    expect(polls).toBe(2);
    expect(h.calls.some((c) => c.startsWith('gh api -X DELETE') || c.startsWith('ssh') || c.includes('vet.sh'))).toBe(false);
  });

  test('a PR that was behind main waits for CI on the merge commit', async () => {
    let polls = 0;
    const ci = () => ({ stdout: JSON.stringify(polls++ ? green : [{ name: 'CI', status: 'in_progress', conclusion: '' }]) });
    const h = harness([...merged(HEAD, T1, T2), [/gh run list/, ci], ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5 });
    await h.run();
    expect(h.calls.filter((c) => c.startsWith('gh run list'))).toHaveLength(2);
    expect(h.logs.join('\n')).toContain('CI on main is awaited');
  });

  test('red CI stops before prod is touched', async () => {
    const red = [{ name: 'CI', status: 'completed', conclusion: 'failure' }];
    const h = harness([[/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(red))], ...prod, ...readback]);
    await expect(h.run()).rejects.toThrow(/CI is red/);
    expect(h.calls.some((c) => c.startsWith('ssh') || c.includes('vet.sh'))).toBe(false);
  });

  test('a busy prod aborts after the wait-idle timeout without a backup', async () => {
    const h = harness([[/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(green))], [/ssh .*psql/, ok('1|0|0')], ...prod, ...readback], { waitIdleMin: 2 });
    await expect(h.run()).rejects.toThrow(/still busy after 2 minutes/);
    expect(names(h.calls)).toEqual([]);
  });

  test('a failed deploy is not retried and the read-back is skipped', async () => {
    const h = harness([[/vet\.sh deploy/, () => ({ code: 1 })], [/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(green))], ...prod, ...readback]);
    await expect(h.run()).rejects.toBeInstanceOf(ShipError);
    expect(h.calls.filter((c) => c.includes('vet.sh deploy'))).toHaveLength(1);
    expect(h.calls.filter((c) => c.includes('vet.sh status'))).toHaveLength(1);
  });

  test('--watch polls until the checks are green, then merges', async () => {
    let polls = 0;
    const view = () => ({ stdout: pr({}, polls++ < 2 ? [{ __typename: 'CheckRun', name: 'CI', status: 'IN_PROGRESS', conclusion: '' }] : undefined) });
    const h = harness([[/gh pr view 5 .*statusCheckRollup/, view], ...merged().slice(1), ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2), ...readback], { pr: 5, watch: true });
    await h.run();
    expect(polls).toBe(3);
    expect(h.calls.filter((c) => c.startsWith('gh pr merge'))).toHaveLength(1);
  });

  test('--watch stops when a check fails or the PR closes', async () => {
    const failing = [{ __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: 'FAILURE' }];
    const a = harness([[/gh pr view 5/, ok(pr({}, failing))]], { pr: 5, watch: true });
    await expect(a.run()).rejects.toThrow(/checks failed: CI \(FAILURE\)/);
    const b = harness([[/gh pr view 5/, ok(pr({ state: 'CLOSED' }))]], { pr: 5, watch: true });
    await expect(b.run()).rejects.toThrow(/CLOSED/);
    expect(names(a.calls)).toEqual([]);
  });

  test('--watch with --dry-run reports once and does not wait', async () => {
    const running = [{ __typename: 'CheckRun', name: 'CI', status: 'IN_PROGRESS', conclusion: '' }];
    const h = harness([[/gh pr view 5/, ok(pr({}, running))], [/git -C \/repo fetch/, ok()], [/rev-parse origin\/main/, ok(MAIN)], [/gh run list/, ok(JSON.stringify(green))], ...prod], { pr: 5, watch: true, dryRun: true });
    expect(await h.run()).toContain('would ship (#11, #12, #5)');
    expect(h.logs.join('\n')).toContain('would poll every 60 s');
    expect(names(h.calls)).toEqual([]);
  });
});

describe('card art check', () => {
  const apps = readFileSync(join(import.meta.dirname, '../apps/web/src/lib/apps.ts'), 'utf8');
  const listing = (slugs: string[]) => [...slugs.map((s) => `samples/app-${s}.jpg`), 'samples/app-x.mp4', 'done'].join('\n');

  test('appSlugs reads every APPS entry of the real apps.ts and leaves out the flag-gated Smart Remake', () => {
    const slugs = appSlugs(apps);
    expect(slugs).toContain('storyboard-video');
    expect(slugs).not.toContain('smart-remake');
    // A reformat of apps.ts must not make the check silently shrink: every slug line but Smart Remake's is read.
    expect(slugs).toHaveLength([...apps.matchAll(/^\s+slug: '/gm)].length - 1);
    expect(appSlugs("    slug: 'a-b',\n    slug: 'smart-remake',\n  slug: 'c',")).toEqual(['a-b']);
  });

  test('missingCardArt lists the slugs without a .jpg and refuses an unfinished listing', () => {
    expect(missingCardArt(['a', 'b'], listing(['a']))).toEqual(['b']);
    expect(missingCardArt(['a', 'b'], listing(['a', 'b']))).toEqual([]);
    expect(missingCardArt(['a'], 'samples/app-a.mp4\ndone\n')).toEqual(['a']);
    expect(missingCardArt(['a'], 'samples/app-a.jpg\n')).toBeNull();
    expect(missingCardArt(['a'], '')).toBeNull();
  });

  test('the host script only lists, prints no setting and has no double quote', () => {
    expect(CARD_ART_SCRIPT).not.toContain('"');
    expect(CARD_ART_SCRIPT).toContain('ListObjectsV2Command');
    expect(CARD_ART_SCRIPT).not.toMatch(/Put|Delete|Copy/);
    expect(CARD_ART_SCRIPT.match(/console\.\w+\([^)]*\)/g)).toEqual(['console.log(o.Key)', "console.log('done')", 'console.error(x.name)']);
  });

  const src = "    slug: 'a-b',\n    slug: 'c',\n";
  const art = (handler: [RegExp, () => object]) => [[/git -C \/repo show .*apps\.ts/, ok(src)], handler] as [RegExp, () => object][];
  const run = async (extra: [RegExp, () => object][]) => {
    const h = harness([...extra, ...merged(), ...readback, ...prod.slice(0, 1), [/vet\.sh status/, statusSeq()], ...prod.slice(2)], { pr: 5 });
    const result = await h.run();
    return { logs: h.logs.join('\n'), calls: h.calls, result };
  };

  test('read-back warns about the apps without art and still succeeds', async () => {
    const r = await run(art([/ssh .*samples\/app-/, ok('samples/app-a-b.jpg\ndone\n')]));
    expect(r.logs).toContain('WARN: apps without card art app-<slug>.jpg: c');
    expect(r.result).toContain('verified');
    expect(r.calls).toContain(`git -C /repo show ${MERGE}:apps/web/src/lib/apps.ts`);
    expect(r.calls.filter((c) => c.startsWith('ssh') && c.includes('node --env-file'))).toHaveLength(1);
    expect(r.calls.find((c) => c.includes('node --env-file'))).toContain('/opt/creative-video-studio/node/bin/node --env-file=/opt/creative-video-studio/.env');
  });

  test('read-back says all apps have art when none is missing', async () => {
    const r = await run(art([/ssh .*samples\/app-/, ok('samples/app-a-b.jpg\nsamples/app-c.jpg\ndone\n')]));
    expect(r.logs).toContain('card art: all 2 apps have app-<slug>.jpg');
  });

  test('a card art check that cannot run is a WARN, not a failure', async () => {
    const broken = await run(art([/ssh .*samples\/app-/, () => ({ code: 1, stderr: 'AccessDenied' })]));
    expect(broken.logs).toContain('WARN: card art not checked, could not list samples on the host: AccessDenied');
    const cutOff = await run(art([/ssh .*samples\/app-/, ok('samples/app-a-b.jpg\n')]));
    expect(cutOff.logs).toContain('WARN: card art not checked');
    const noSource = await run([[/git -C \/repo show .*apps\.ts/, () => ({ code: 128, stderr: 'fatal: path missing' })]]);
    expect(noSource.logs).toContain('WARN: card art not checked, no app slugs found');
    expect(noSource.result).toContain('verified');
  });

  test('a dry run prints the check for origin/main and changes nothing', async () => {
    const h = harness([[/rev-parse origin\/main/, ok(MAIN)], [/git -C \/repo fetch/, ok()], [/gh run list/, ok(JSON.stringify(green))], ...art([/ssh .*samples\/app-/, ok('samples/app-c.jpg\ndone\n')]), ...prod], { dryRun: true });
    await h.run();
    expect(h.logs.join('\n')).toContain('WARN: apps without card art app-<slug>.jpg: a-b');
    expect(h.calls).toContain(`git -C /repo show ${MAIN}:apps/web/src/lib/apps.ts`);
    expect(names(h.calls)).toEqual([]);
  });
});
