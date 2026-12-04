// Helpers shared by the specs. The name ends in .test.ts, like the specs, so the UI strings below pass the English check;
// Playwright runs only *.e2e.test.ts (see playwright.config.ts) and Vitest skips this folder.
import { crc32, deflateSync } from 'node:zlib';
import { type Browser, expect, type Locator, type Page } from '@playwright/test';
import { CHANGELOG } from '../src/lib/changelog';
import { PASSWORD, USERS, type UserKey } from './users';

/** Numbers each fixture file, so no two are the same bytes: an upload of a file the member already has returns that photo instead of a new one. */
let made = 0;

/** A small valid 8x8 PNG, made here so no product image is needed; a text chunk keeps each one apart. */
export function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(8 * 3, 0x80)]);
  const pixels = Buffer.concat(Array.from({ length: 8 }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('tEXt', Buffer.from(`n\0${++made}`)), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** An 8x8 grey JPEG, for sample names that must end in .jpg (posters); a few bytes after its end keep each one apart. */
export function jpg(): Buffer {
  const base = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwAooooA/9k=', 'base64');
  return Buffer.concat([base, Buffer.from(`n${++made}`)]); // decoders stop at the end-of-image marker, so trailing bytes are ignored
}

/** Waits until the login form has hydrated (its submit is disabled until then): text typed earlier is reset to empty by hydration. */
export async function loginReady(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
}

/** Goes to `path` from an app page whose session just ended: that page sends itself to /login?next=… on its next 401 (lib/api.ts), which aborts this goto, so go again. */
export async function gotoPastSignOut(page: Page, path: string): Promise<void> {
  await page.goto(path).catch(async (e: Error) => {
    if (!e.message.includes('ERR_ABORTED')) throw e;
    await page.goto(path);
  });
}

// A production build (CVS_E2E_BUILD=1) turns on better-auth's per-address limiter, which allows 3 sign-ins in 10 s. Each sign-in gets its own
// address through the header the app reads it from (lib/auth.ts), so the specs' quick sign-ins are not refused. Cloudflare sets it in production.
let address = Math.floor(Math.random() * 0xffffff);
/** Sends this page's next requests from a new client address (see above). */
export async function newAddress(page: Page): Promise<void> {
  address = (address + 1) & 0xffffff;
  await page.context().setExtraHTTPHeaders({ 'cf-connecting-ip': `10.${address >> 16}.${(address >> 8) & 255}.${address & 255}` });
}

/**
 * Signs in through the form; the first-visit card on Explore counts as already closed unless `welcome` asks for it, and so does every
 * changelog tip card (it depends on the day the spec runs) unless `tips` asks for them.
 */
export async function signIn(page: Page, who: UserKey, { welcome = false, tips = false } = {}): Promise<void> {
  await newAddress(page);
  if (!welcome) await page.addInitScript(() => localStorage.setItem('cvs.welcome.done', '1'));
  if (!tips) await page.addInitScript((ats) => localStorage.setItem('cvs.changelog.tipsClosed', JSON.stringify(ats)), CHANGELOG.map((e) => e.at));
  await gotoPastSignOut(page, '/login');
  await loginReady(page);
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Mật khẩu').fill(PASSWORD);
  // A redirect the previous page had already started can land after the goto, as /login?next=…; the sign-in then goes to that page, so go on to Create from there.
  const next = new URL(page.url()).searchParams.get('next');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  if (next) {
    await expect.poll(() => { const u = new URL(page.url()); return u.pathname + u.search; }).toBe(next);
    await page.goto('/create');
  }
  await expect(page).toHaveURL(/\/create$/);
  // Wait for hydration, so the next link click navigates client-side and the next page's file inputs are already enabled.
  await expect(page.getByLabel('Ảnh sản phẩm')).toBeEnabled();
  // The click leaves the pointer where the login's submit button was, which can hover a Create card and skew geometry checks.
  await page.mouse.move(0, 0);
}

/**
 * Sends an Admin sample request until it succeeds. Under a full run the dev server can drop a connection (ECONNRESET), and a PUT or DELETE of a
 * sample gives the same result when sent again, so a dropped one is retried rather than failing the spec in its setup or cleanup.
 */
export const settled = (send: () => Promise<{ ok(): boolean }>, name: string): Promise<void> =>
  expect(async () => expect((await send()).ok(), name).toBe(true)).toPass({ timeout: 30_000 });

/** Puts finished jobs on their page's Examples tab, as an Admin does from the Library, signed in as the Admin in a context of its own so the caller's session stays. */
export async function addExamples(browser: Browser, ids: string[]): Promise<void> {
  const context = await browser.newContext();
  try {
    const admin = await context.newPage();
    await signIn(admin, 'admin');
    for (const id of ids) await settled(() => admin.request.put(`/api/jobs/${id}/example`), `example ${id}`);
  } finally {
    await context.close();
  }
}

/** Opens Try On and waits until its form has hydrated (as signIn waits for Create's), opening it again if another page answered the first time. */
export async function gotoTryOn(page: Page): Promise<void> {
  await expect(async () => {
    await page.goto('/try-on');
    await expect(page).toHaveURL(/\/try-on$/, { timeout: 5_000 });
    await expect(page.getByLabel('Ảnh trang phục')).toBeEnabled({ timeout: 10_000 });
  }).toPass({ timeout: 60_000 });
}

/** The account button: the sidebar's bottom chip, or the avatar in the top bar below 1024 px. */
export const accountButton = (page: Page): Locator => page.getByRole('button', { name: /^Tài khoản: / });

/** Opens a page tab such as History. Retries the click, as a click before hydration does nothing (as openSettings does with the account menu). */
export async function openTab(page: Page, name: string): Promise<void> {
  const tab = page.getByRole('tab', { name });
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 2_000 });
  }).toPass();
}

/** Image Generation's prompt bar folds the store, its brand kit, the saved settings and the sent prompt under a more-options pill on a wide screen: opens
 * it. Elsewhere, and on a phone, there is no such button and nothing to do. */
export async function openMore(page: Page): Promise<void> {
  const more = page.getByRole('button', { name: /^Tuỳ chọn khác/ });
  if ((await more.count()) === 0) return;
  await expect(async () => {
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 });
  }).toPass();
}

/** Opens the My templates list. Retries the click, as a click before hydration only focuses the button (as openTab does with a tab). */
export async function openTemplates(page: Page): Promise<Locator> {
  await openMore(page);
  const dialog = page.getByRole('dialog', { name: 'Thiết lập đã lưu' });
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Thiết lập đã lưu' }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return dialog;
}

/** Opens the Khung prompt dialog. Retries the click, as a click before hydration does nothing (as openTemplates does). */
export async function openPromptTemplates(page: Page): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: 'Khung prompt' });
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Khung prompt' }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return dialog;
}

/** Opens the "Lượt tạo của tôi" drawer of a page without its own History. Retries the click, as a click before hydration does nothing (as openTemplates does). */
export async function openJobs(page: Page): Promise<Locator> {
  const drawer = page.getByRole('dialog', { name: 'Lượt tạo của tôi' });
  await expect(async () => {
    if (!(await drawer.isVisible())) await page.getByRole('button', { name: /^Lượt tạo/ }).click();
    await expect(drawer).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return drawer;
}

/** Opens Settings the way a user does: the account menu, then its first item. Retries the menu, as a click before hydration does nothing. */
export async function openSettings(page: Page): Promise<Locator> {
  const menu = page.getByRole('menu', { name: /^Tài khoản: / });
  await expect(async () => {
    if (!(await menu.isVisible())) await accountButton(page).click();
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await menu.getByRole('menuitem', { name: /^Cài đặt/ }).click();
  const settings = page.getByRole('dialog', { name: 'Cài đặt' });
  await expect(settings).toBeVisible();
  return settings;
}

// The Create form's selects are custom: a button (role combobox) that opens a listbox. These helpers drive them the way a user does.

/** The select with this label. Its `data-value` attribute holds the chosen value. */
export const select = (page: Page, label: string): Locator => page.getByRole('combobox', { name: label, exact: true });
/** The options of an open select. */
export const optionsOf = (page: Page, label: string): Locator => page.getByRole('listbox', { name: label, exact: true }).getByRole('option');

/** Opens the select and picks the option with this value (`data-value`). */
export async function selectValue(page: Page, label: string, value: string): Promise<void> {
  await select(page, label).click();
  await optionsOf(page, label).and(page.locator(`[data-value="${value}"]`)).click();
}

/** Opens the select and picks the option with this text. */
export async function selectText(page: Page, label: string, text: string): Promise<void> {
  await select(page, label).click();
  await optionsOf(page, label).getByText(text, { exact: true }).click();
}

/** The Create form's chosen preset: the banner title, whose `data-value` holds the preset id ('' for a prompt of one's own). */
export const presetOf = (page: Page): Locator => page.locator('.banner-text strong');
/** The cards of the preset picker, opened from the banner. */
export const presetCards = (page: Page): Locator => page.getByRole('list', { name: 'Danh sách mẫu chuyển động' }).getByRole('button');

/** Opens the preset picker from the banner and picks the card with this preset id (an empty id for a prompt of one's own). */
export async function pickPreset(page: Page, value: string): Promise<void> {
  await page.getByRole('button', { name: 'Chọn mẫu chuyển động khác' }).click();
  await presetCards(page).and(page.locator(`[data-value="${value}"]`)).click();
  await expect(presetOf(page)).toHaveAttribute('data-value', value);
}

/** Opens the select, checks the full list of options, and closes it again with the mouse. */
export async function expectOptions(page: Page, label: string, texts: string[]): Promise<void> {
  await select(page, label).click();
  await expect(optionsOf(page, label)).toHaveText(texts);
  await select(page, label).click();
  await expect(select(page, label)).toHaveAttribute('aria-expanded', 'false');
}

/** The model picker's button; its text is the chosen model. */
export const modelButton = (page: Page): Locator => page.getByRole('button', { name: /^Mô hình / });

/** Opens the model panel, searches for the name (so a model in a family flyout is found too) and picks the model whose row matches. The name's source must be plain text. */
export async function pickModel(page: Page, name: RegExp): Promise<void> {
  // Retries the button, as a click before hydration does nothing (as openSettings does with the account menu).
  const dialog = page.getByRole('dialog', { name: 'Chọn mô hình' });
  await expect(async () => {
    if (!(await dialog.isVisible())) await modelButton(page).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await dialog.getByRole('combobox', { name: 'Tìm mô hình' }).fill(name.source);
  await page.getByRole('option', { name }).click();
}

/** Uploads one image on the Create page, keeps the pre-selected model and presses Run. `preset` (default `gentle-push-in`, as the form starts on a free prompt), `ratio` and `duration` are option values; `store` is the name of a store in the picker. */
export async function runInUi(page: Page, options: { preset?: string; ratio?: string; duration?: string; store?: string } = {}): Promise<void> {
  await expect(page.getByLabel('Ảnh sản phẩm')).toBeEnabled(); // the file input stays disabled until hydration; files set before it are dropped
  await page.getByLabel('Ảnh sản phẩm').setInputFiles({ name: 'shirt.png', mimeType: 'image/png', buffer: png() });
  await expect(page.getByRole('img', { name: 'shirt.png' })).toBeVisible();
  await pickPreset(page, options.preset ?? 'gentle-push-in');
  if (options.ratio) await selectValue(page, 'Tỉ lệ khung hình', options.ratio);
  if (options.duration) await selectValue(page, 'Thời lượng', options.duration);
  if (options.store) await selectText(page, 'Cửa hàng/Thương hiệu', options.store);
  await expect(modelButton(page)).toContainText('Mock E2E');
  await page.getByRole('button', { name: 'Tạo video' }).click();
  await expect(page.getByText('Đã gửi lượt tạo')).toBeVisible();
}

/** Starts a mock job through the API with the page's session; returns the job id. */
export async function runViaApi(page: Page): Promise<string> {
  const up = await page.request.post('/api/assets', { multipart: { file: { name: 'shirt.png', mimeType: 'image/png', buffer: png() } } });
  expect(up.status()).toBe(201);
  const { assets } = (await up.json()) as { assets: { id: string }[] };
  const job = await page.request.post('/api/jobs', {
    data: { assetIds: [assets[0]!.id], modelId: 'mock-e2e', presetId: 'gentle-push-in', ratio: '9:16', durationSec: 5 },
  });
  expect(job.status()).toBe(201);
  return ((await job.json()) as { id: string }).id;
}

/** Waits for the member's jobs to finish and deletes the finished ones: a test that reads its own History or remembered settings then starts the same on a retry. */
export async function clearMyJobs(page: Page): Promise<void> {
  const mine = async () => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs?: { id: string; status: string }[] }).jobs ?? [];
  await expect.poll(async () => (await mine()).every((j) => !['queued', 'submitting', 'running'].includes(j.status)), { timeout: 60_000 }).toBe(true);
  for (const j of await mine()) if (j.status === 'succeeded') expect((await page.request.delete(`/api/jobs/${j.id}`)).ok()).toBe(true);
}

/** `YYYYMMDD` of today in Vietnam, the first part of a download name. */
export const today = (): string => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()).replaceAll('-', '');
