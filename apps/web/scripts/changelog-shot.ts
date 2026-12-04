// pnpm changelog-shot <PR> <path> [--video] [--dry-run]: signs in to the live studio as the first Admin (CVS_ADMIN_EMAIL and CVS_ADMIN_PASSWORD
// from the root .env), opens <path>, saves a 1280x800 picture of it, and with --video a short screen recording that scrolls the page,
// uploads them as the samples changelog-pr-<PR>.jpg (and .mp4) that the changelog shows for the entry, writes `media` into
// changelog-entries/pr-<PR>.ts when it lacks one, and signs out. --dry-run saves the files under the OS temp folder and uploads nothing.
// The Admin's email in the sidebar is blurred, as members see these pictures. The recording needs ffmpeg on PATH (WebM to MP4).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

export interface ShotArgs {
  pr: number;
  path: string;
  video: boolean;
  dryRun: boolean;
}

/** The command line, or the usage text when it is wrong. */
export function parseArgs(argv: string[]): ShotArgs | string {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const [pr, path, ...rest] = argv.filter((a) => !a.startsWith('--'));
  const unknown = [...flags].filter((f) => f !== '--video' && f !== '--dry-run');
  const usage = 'usage: pnpm changelog-shot <PR number> <path such as /apps/video-edit> [--video] [--dry-run]';
  if (!pr || !/^[1-9]\d*$/.test(pr) || !path?.startsWith('/') || path.startsWith('//') || rest.length > 0 || unknown.length > 0) return usage;
  return { pr: Number(pr), path, video: flags.has('--video'), dryRun: flags.has('--dry-run') };
}

/** The sample names an entry's pictures go under: `media` names the picture, and the changelog plays the .mp4 of the same name when there is one. */
export const sampleNames = (pr: number) => ({ picture: `changelog-pr-${pr}.jpg`, video: `changelog-pr-${pr}.mp4` });

/** The entry file with `media: '<name>'` added before its `prs`, or null when it already names one (left as it is) or has no `prs` line. */
export function withMedia(source: string, name: string): string | null {
  if (/^\s*media:/m.test(source)) return null;
  const at = /^(\s*)prs:/m.exec(source);
  if (!at) return null;
  return `${source.slice(0, at.index)}${at[1]}media: '${name}',\n${source.slice(at.index)}`;
}

const VIEW = { width: 1280, height: 800 };
// Members see these pictures, but they are taken as an Admin: blur the email and hide what only an Admin sees (admin entries, PR links,
// vote counts, the Admin nav item, the fal balance notice). shortcut: the Admin-only "operations" kind chip on /changelog still shows.
const ADMIN_ONLY = [
  '.account-email { filter: blur(5px); }',
  '.changelog-entry:has(.changelog-admin), .changelog-entry a[href*="/pull/"], .changelog-vote-counts, .sidebar nav a[href^="/admin"], .fal-low { display: none !important; }',
].join('\n');

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === 'string') throw new Error(args);
  const base = (process.env.CVS_SHOT_URL ?? 'https://video.vetgroup.net').replace(/\/$/, '');
  const email = process.env.CVS_ADMIN_EMAIL;
  const password = process.env.CVS_ADMIN_PASSWORD;
  if (!email || !password) throw new Error('CVS_ADMIN_EMAIL and CVS_ADMIN_PASSWORD must be set (the root .env)');
  const names = sampleNames(args.pr);
  const dir = mkdtempSync(join(tmpdir(), 'changelog-shot-'));
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, ...(args.video ? { recordVideo: { dir, size: VIEW } } : {}) });
  const api = context.request;
  // Ctrl-C skips `finally`: sign out first so no Admin session is left behind.
  process.once('SIGINT', () => void api.post(`${base}/api/auth/sign-out`, { headers: { origin: base } }).finally(() => process.exit(130)));
  try {
    const signIn = await api.post(`${base}/api/auth/sign-in/email`, { data: { email, password }, headers: { origin: base } });
    if (!signIn.ok()) throw new Error(`sign-in failed: HTTP ${signIn.status()}`);
    if (((await signIn.json().catch(() => ({}))) as { twoFactorRedirect?: boolean }).twoFactorRedirect) throw new Error('the Admin account asks for a second factor, which this command cannot give: use an Admin without two-factor sign-in');
    const page = await context.newPage();
    const opened = Date.now(); // the recording starts here, blank until the page is up
    const res = await page.goto(`${base}${args.path}`, { waitUntil: 'networkidle' });
    // Never publish an error or sign-in page as the release picture.
    if (!res?.ok()) throw new Error(`${args.path} answered HTTP ${res?.status() ?? 'nothing'}: nothing saved or uploaded`);
    if (new URL(page.url()).pathname === '/login') throw new Error(`${args.path} sent the Admin to the sign-in page: nothing saved or uploaded`);
    await page.addStyleTag({ content: ADMIN_ONLY });
    await page.waitForTimeout(1500); // pictures and the first frame of a card's clip settle
    const picture = await page.screenshot({ type: 'jpeg', quality: 82 });
    const ready = (Date.now() - opened) / 1000;
    writeFileSync(join(dir, names.picture), picture);
    let clip: Buffer | null = null;
    if (args.video) {
      // A slow look down the page and back, about six seconds.
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 60), await page.waitForTimeout(160);
      await page.waitForTimeout(800);
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -60), await page.waitForTimeout(120);
      await page.waitForTimeout(600);
      const webm = await page.video()!.path();
      await page.close();
      const mp4 = join(dir, names.video);
      const ff = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', ready.toFixed(2), '-i', webm, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-movflags', '+faststart', mp4]);
      if (ff.error || ff.status !== 0) throw new Error(`ffmpeg could not make the MP4 (is it on PATH?): ${ff.error?.message ?? ff.stderr.toString().trim()}`);
      clip = readFileSync(mp4);
      rmSync(webm); // its first seconds were recorded before the blur went on
    }
    console.log(`saved ${dir}`);
    if (args.dryRun) return;
    const uploads: [string, Buffer, string][] = [[names.picture, picture, 'image/jpeg'], ...(clip ? [[names.video, clip, 'video/mp4'] as [string, Buffer, string]] : [])];
    for (const [name, body, type] of uploads) {
      const put = await api.put(`${base}/api/admin/samples/${name}`, { data: body, headers: { 'content-type': type, origin: base } });
      if (!put.ok()) throw new Error(`upload of ${name} failed: HTTP ${put.status()} ${await put.text()}`);
      console.log(`uploaded ${name} (${body.byteLength} bytes)`);
    }
    const file = fileURLToPath(new URL(`../src/lib/changelog-entries/pr-${args.pr}.ts`, import.meta.url));
    if (!existsSync(file)) console.log(`no entry file pr-${args.pr}.ts yet: add media: '${names.picture}' to it`);
    else {
      const next = withMedia(readFileSync(file, 'utf8'), names.picture);
      if (next) writeFileSync(file, next), console.log(`added media to pr-${args.pr}.ts`);
      else console.log(`pr-${args.pr}.ts already names its media (or has no prs line): left as it is`);
    }
  } finally {
    // Never leave an Admin session behind: say so when the sign-out fails, so it can be revoked under Settings > Security.
    const out = await api.post(`${base}/api/auth/sign-out`, { headers: { origin: base } }).catch(() => null);
    if (!out?.ok()) console.error('WARN: sign-out failed; revoke the session under Settings > Security');
    await context.close();
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
