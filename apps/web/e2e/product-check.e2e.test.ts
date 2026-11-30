// The product check (jobs.qc) end to end: the e2e worker checks the listing set's mock results with its stand-in (CVS_FAKE_QC, serve.ts), which flags a
// product photo named qc-flag*. The flag and its reason show on the History card, after a reload, in the full-screen viewer and in the Library; the
// creator's one paid action on it is the redo button, the same rerun as the usual one; another member sees the flag only.
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { createPool } from '@cvs/db/client';
import { expect, type Page, test } from '@playwright/test';
import { listingShotPrompt } from '../src/lib/apps';
import { openTab, png, signIn } from './support.test';

const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${process.env.CVS_E2E_DB ?? 'cvs_e2e'}`;
const db = createPool(url.toString(), 2);

test.afterAll(async () => {
  await db.end();
});

test.describe.configure({ mode: 'serial' });

const TITLE = 'Sản phẩm có thể đã bị đổi';
const REASON = 'In, chữ hoặc logo bị méo hoặc thay đổi';
const SHOTS = { white: 'Nền trắng', christmas: 'Giáng sinh' } as const;

/** A listing set Run of one shot on the mock pets model, from a product photo with this file name. */
async function runListing(page: Page, file: string, shot: keyof typeof SHOTS): Promise<string> {
  const up = await page.request.post('/api/assets', { multipart: { file: { name: file, mimeType: 'image/png', buffer: png() } } });
  expect(up.status()).toBe(201);
  const input = ((await up.json()) as { assets: { id: string }[] }).assets[0]!.id;
  const res = await page.request.post('/api/jobs', {
    data: { feature: 'listing_set', modelId: 'mock-pets-e2e', assetIds: [input], ratio: 'auto', prompt: listingShotPrompt(shot), enhance: false, params: { resolution: '1K', shot, batch: randomUUID() } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const qcOf = async (id: string) => ((await db.query('select qc from jobs where id = $1', [id])).rows[0] as { qc: { status: string; issues?: unknown } | null }).qc;
const card = (page: Page, shot: keyof typeof SHOTS) => page.locator('.job-card').filter({ has: page.getByRole('heading', { name: `Bộ ảnh listing · ${SHOTS[shot]}`, level: 3 }) });
/** Waits out the History panel's fade-in and the colours a theme switch fades, as apps.e2e does, so axe reads settled colours. */
const settled = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition || (a instanceof CSSAnimation && a.animationName === 'panel-in')).map((a) => a.finished.catch(() => {}))));
const openHistory = async (page: Page) => {
  await page.goto('/apps/listing-set');
  await openTab(page, 'Lịch sử');
};

let flagged = '';

test('a flagged listing set result shows its reason on the card within a poll, after a reload, in the viewer and in the Library, and Làm lại runs it again', async ({ page }) => {
  await signIn(page, 'qcflaga');
  flagged = await runListing(page, 'qc-flag.png', 'white');
  const passed = await runListing(page, 'mug.png', 'christmas');
  await openHistory(page); // the jobs are in flight, so the tray reads them every 5 s

  // The worker writes a real verdict on the job; the model's notes stay in the database.
  await expect.poll(async () => [(await qcOf(flagged))?.status, (await qcOf(passed))?.status], { timeout: 90_000 }).toEqual(['flagged', 'ok']);
  expect((await qcOf(flagged))?.issues).toEqual([{ type: 'print', note: 'fake flag' }]);
  const api = await (await page.request.get(`/api/jobs/${flagged}`)).json();
  expect(api.qc).toEqual({ status: 'flagged', reasons: [REASON] });

  // The tray polls every 5 s while a check is pending, so the flag shows within one poll of the verdict.
  const bad = card(page, 'white');
  await expect(bad.getByText(TITLE)).toBeVisible({ timeout: 8_000 });
  await expect(bad.getByText(REASON)).toBeVisible();
  await expect(bad.getByRole('button', { name: 'Làm lại' })).toHaveCount(1);
  await expect(bad.getByRole('button', { name: 'Chạy lại' })).toHaveCount(0);
  const good = card(page, 'christmas');
  await expect(good.getByRole('button', { name: 'Chạy lại' })).toBeVisible();
  await expect(good.getByText(TITLE)).toHaveCount(0);
  await expect(good.getByRole('button', { name: 'Làm lại' })).toHaveCount(0);

  // The full-screen viewer says it over the picture.
  await bad.getByRole('button', { name: 'Toàn màn hình' }).click();
  const viewer = page.locator('dialog.image-viewer');
  await expect(viewer.getByText(`${TITLE} · ${REASON}`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();

  // History after a reload, and the Library: the card shows the flag, the detail the flag and Làm lại where Chạy lại was.
  await openHistory(page);
  await expect(card(page, 'white').getByText(TITLE)).toBeVisible();
  await page.goto('/library');
  const item = page.locator(`article[data-clip-id="${flagged}"]`);
  await expect(item.getByText(TITLE)).toBeVisible();
  await expect(page.locator(`article[data-clip-id="${passed}"]`).getByText(TITLE)).toHaveCount(0);
  await item.getByRole('button', { name: 'Xem chi tiết' }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText(REASON)).toBeVisible();
  await expect(detail.getByRole('button', { name: /^Làm lại/ })).toBeVisible();
  await expect(detail.getByRole('button', { name: /^Chạy lại/ })).toHaveCount(0);

  // Làm lại sends the rerun at once (the mock costs under $1: no confirm), held disabled while it sends, and a new card comes.
  await openHistory(page);
  const sent: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/jobs', async (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON());
      await held;
    }
    await route.continue();
  });
  const redo = card(page, 'white').first().getByRole('button', { name: 'Làm lại' });
  await redo.click();
  await expect(redo).toBeDisabled();
  release();
  await expect(page.locator('.job-card')).toHaveCount(3);
  // A mock job is booked at $0, so the first send meets the server's price (409) and confirmRerun sends again at it, as for Chạy lại.
  expect(sent).toEqual([{ rerunOf: flagged, maxUsd: 0 }, { rerunOf: flagged, maxUsd: 0.15 }]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('another member sees the flag in the Library without the Làm lại button', async ({ page }) => {
  expect(flagged).not.toBe('');
  await signIn(page, 'qcflagb');
  await page.goto('/library');
  const item = page.locator(`article[data-clip-id="${flagged}"]`);
  await expect(item.getByText(TITLE)).toBeVisible();
  await item.getByRole('button', { name: 'Xem chi tiết' }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText(REASON)).toBeVisible();
  await expect(detail.getByRole('button', { name: /^(Làm lại|Chạy lại)/ })).toHaveCount(0);
});

test('the flagged card takes a 44 px tap on Làm lại and passes axe in light and dark, on a phone, a tablet and a desktop', async ({ page }) => {
  expect(flagged).not.toBe('');
  await signIn(page, 'qcflaga');
  for (const [width, height] of [[390, 844], [820, 1180], [1280, 900]] as const) {
    await page.setViewportSize({ width, height });
    await openHistory(page);
    const bad = card(page, 'white').filter({ hasText: TITLE }).first();
    const box = (await bad.getByRole('button', { name: 'Làm lại' }).boundingBox())!;
    expect([width, box.width >= 44, box.height >= 44]).toEqual([width, true, true]);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settled(page);
      const found = (await new AxeBuilder({ page }).include('.job-card:has(.qc-flag)').analyze()).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect([width, scheme, found.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)]).toEqual([width, scheme, []]);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await page.goto('/library');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await settled(page);
    await expect(page.locator(`article[data-clip-id="${flagged}"] .qc-flag`)).toBeVisible();
    const found = (await new AxeBuilder({ page }).include(`article[data-clip-id="${flagged}"]`).analyze()).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect([scheme, found.map((v) => v.id)]).toEqual([scheme, []]);
  }
});
