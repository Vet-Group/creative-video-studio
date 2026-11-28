// Motion polish (owner, 2026-11-28): the sample loops pause under reduced motion and by a switch in the account menu (WCAG 2.2.2), a move between pages and a tab switch run
// as view transitions that never touch the sidebar or block a click, and the lightbox grows out of the card that opened it and goes back faster.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { accountButton, gotoTryOn, jpg, modelButton, png, runViaApi, signIn } from './support.test';

const clip = readFileSync(fileURLToPath(new URL('../public/fixtures/examples/example-1.mp4', import.meta.url)));
const playing = (video: Locator) => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0);
const still = (video: Locator) => video.evaluate((v: HTMLVideoElement) => v.paused && v.currentTime === 0);
/** Opens the account menu and presses its loops switch under the given name. */
async function pressLoops(page: Page, name: 'Tạm dừng video xem trước' | 'Phát video xem trước') {
  await accountButton(page).click();
  await page.getByRole('menuitem', { name }).click();
}

/** Uploads Character Swap's card art (a loop and its poster) as the Admin for `body`, then takes it away. */
async function withAppArt(page: Page, body: () => Promise<void>) {
  const files: [string, Buffer, string][] = [['app-character-swap.mp4', clip, 'video/mp4'], ['app-character-swap.jpg', jpg(), 'image/jpeg']];
  const asAdmin = async (each: (name: string, data: Buffer, type: string) => Promise<{ ok(): boolean }>) => {
    await page.context().clearCookies();
    await signIn(page, 'admin');
    for (const [name, data, type] of files) expect((await each(name, data, type)).ok()).toBe(true);
    await page.context().clearCookies();
  };
  await asAdmin((name, data, type) => page.request.put(`/api/admin/samples/${name}`, { data, headers: { 'content-type': type } }));
  try {
    await body();
  } finally {
    await asAdmin((name) => page.request.delete(`/api/admin/samples/${name}`));
  }
}
const appCard = (page: Page) => page.getByRole('list', { name: 'Danh sách ứng dụng' }).locator('a[href="/apps/character-swap"] video');

test('with reduced motion the card loops stay on their poster; Phát video xem trước starts them and the choice survives a reload', async ({ page }) => {
  await withAppArt(page, async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, 'member6');
    await page.goto('/apps');
    const card = appCard(page);
    await card.scrollIntoViewIfNeeded();
    await expect(card).toHaveAttribute('poster', /app-character-swap\.jpg/);
    await page.waitForTimeout(1000); // long enough for an autoplay to have started
    expect(await still(card)).toBe(true);

    await pressLoops(page, 'Phát video xem trước');
    await expect.poll(() => playing(card)).toBe(true);
    await page.reload();
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => playing(card)).toBe(true);
    await accountButton(page).click();
    await expect(page.getByRole('menuitem', { name: 'Tạm dừng video xem trước' })).toBeVisible(); // the choice, not the system setting, now rules
  });
});

test('the switch pauses every card loop on its poster, resumes them, and the choice survives a reload', async ({ page }) => {
  await withAppArt(page, async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, 'member6');
    await page.goto('/apps');
    const card = appCard(page);
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => playing(card)).toBe(true);

    await pressLoops(page, 'Tạm dừng video xem trước');
    await expect.poll(() => still(card)).toBe(true); // back on the poster, not frozen on a frame
    await expect(card).toHaveAttribute('poster', /app-character-swap\.jpg/);
    await page.reload();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    expect(await still(card)).toBe(true);

    await pressLoops(page, 'Phát video xem trước');
    await expect.poll(() => playing(card)).toBe(true);
    await page.reload();
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => playing(card)).toBe(true);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the switch is a 44 px target in the avatar menu and pauses the gallery tiles that play there', async ({ page }) => {
    await signIn(page, 'member6');
    await page.goto('/create');
    await expect(modelButton(page)).toContainText('Mock E2E'); // hydrated: the tab click lands
    await page.getByRole('tab', { name: 'Ví dụ' }).click();
    const videos = page.locator('.masonry video');
    await expect(videos.first()).toBeAttached();
    await expect.poll(() => videos.evaluateAll((vs) => vs.filter((v) => !(v as HTMLVideoElement).paused).length)).toBeGreaterThan(0);

    await accountButton(page).click();
    const item = page.getByRole('menuitem', { name: 'Tạm dừng video xem trước' });
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await item.click();
    await expect.poll(() => videos.evaluateAll((vs) => vs.filter((v) => !(v as HTMLVideoElement).paused).length)).toBe(0);
  });
});

/** Counts the calls to document.startViewTransition, by the kinds of transition asked for, and keeps the names of the animations each one ran once it was ready. */
async function watchTransitions(page: Page) {
  await page.addInitScript(() => {
    const calls: string[] = [];
    const ran: string[] = [];
    Object.assign(window, { transitions: calls, transitionAnimations: ran });
    const start = document.startViewTransition?.bind(document);
    if (!start) return;
    document.startViewTransition = ((arg?: unknown) => {
      calls.push(typeof arg === 'object' && arg ? ((arg as { types?: string[] }).types ?? ['object']).join(',') : 'callback');
      const t = start(arg as never);
      t.ready.then(() => ran.push(...document.getAnimations().map((a) => (a as CSSAnimation).animationName ?? ''))).catch(() => {});
      return t;
    }) as typeof document.startViewTransition;
  });
  const names = () => page.evaluate(() => (window as unknown as { transitionAnimations: string[] }).transitionAnimations);
  return Object.assign(() => page.evaluate(() => (window as unknown as { transitions: string[] }).transitions), { animations: names });
}

test('a move between pages is a view transition; the sidebar has its own name and no click waits for it', async ({ page }) => {
  const calls = await watchTransitions(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'member6');
  await page.goto('/create');
  await expect(page.locator('.sidebar')).toHaveCSS('view-transition-name', 'shell-sidebar');
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  const before = (await calls()).length;
  await nav.getByRole('link', { name: 'Thư viện', exact: true }).click();
  await nav.getByRole('link', { name: 'Khám phá', exact: true }).click(); // at once, without waiting for the first page
  await expect(page).toHaveURL(/\/explore/);
  await expect(page.getByRole('main')).toBeVisible();
  expect((await calls()).length).toBeGreaterThan(before);
  // The page leaving fades out and the one arriving fades in (globals.css, "View transitions").
  await expect.poll(() => calls.animations()).toEqual(expect.arrayContaining(['vt-fade-out', 'vt-fade-in']));
});

test('under reduced motion the shell takes no view-transition name and a move between pages still lands', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'member6');
  await page.goto('/create');
  await expect(page.locator('.sidebar')).toHaveCSS('view-transition-name', 'none');
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Thư viện', exact: true }).click();
  await expect(page).toHaveURL(/\/library/);
});

test('switching a tool tab runs inside a view transition, and still switches under reduced motion', async ({ page }) => {
  const calls = await watchTransitions(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'member6');
  await page.goto('/create');
  await expect(modelButton(page)).toContainText('Mock E2E'); // hydrated: the tab click lands
  await page.getByRole('tab', { name: 'Ví dụ' }).click();
  await expect(page.getByRole('tab', { name: 'Ví dụ' })).toHaveAttribute('aria-selected', 'true');
  expect(await calls()).toContain('tab');
  await page.getByRole('tab', { name: 'Lịch sử' }).click();
  await expect(page.getByRole('tab', { name: 'Lịch sử' })).toHaveAttribute('aria-selected', 'true');

  const before = (await calls()).length;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('tab', { name: 'Giới thiệu' }).click();
  await expect(page.getByRole('tab', { name: 'Giới thiệu' })).toHaveAttribute('aria-selected', 'true');
  expect((await calls()).slice(before)).not.toContain('tab');
});

/** Records the dialog animations the lightbox zoom starts (its keyframes and duration), apart from the backdrop's. */
async function watchZoom(page: Page) {
  await page.addInitScript(() => {
    const zooms: { transform: string; opacity: number; duration: number }[] = [];
    Object.assign(window, { zooms });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes: Keyframe[], options?: KeyframeAnimationOptions) {
      if (this instanceof HTMLDialogElement && !options?.pseudoElement && Array.isArray(keyframes) && keyframes.some((k) => k.transform)) {
        const first = keyframes[0]!;
        zooms.push({ transform: String(first.transform), opacity: Number(first.opacity), duration: Number(options?.duration) });
      }
      return animate.call(this, keyframes, options);
    } as typeof Element.prototype.animate;
  });
  return () => page.evaluate(() => (window as unknown as { zooms: { transform: string; opacity: number; duration: number }[] }).zooms);
}

test('an Examples picture opens by growing out of its card, and Esc takes it back faster with the focus on the card; under reduced motion it just opens and closes', async ({ page }) => {
  const zooms = await watchZoom(page);
  const details = { feature: 'try_on', images: [{ sample: 'try-on-example-1-model.png' }, { sample: 'try-on-example-1-garment-1.png' }], garments: 1, brief: 'Sitting in a velvet armchair.', modelId: 'mock-image-e2e', ratio: '3:4', resolution: '1K', date: '2026-08-18' };
  const files: [string, Buffer, string][] = [
    ['try-on-example-1.jpg', jpg(), 'image/jpeg'], ['try-on-example-1.json', Buffer.from(JSON.stringify(details)), 'application/json'],
    ['try-on-example-1-model.png', png(), 'image/png'], ['try-on-example-1-garment-1.png', png(), 'image/png'],
  ];
  const asAdmin = async (each: (name: string, data: Buffer, type: string) => Promise<{ ok(): boolean }>) => {
    await page.context().clearCookies();
    await signIn(page, 'admin');
    for (const [name, data, type] of files) expect((await each(name, data, type)).ok()).toBe(true);
    await page.context().clearCookies();
  };
  await asAdmin((name, data, type) => page.request.put(`/api/admin/samples/${name}`, { data, headers: { 'content-type': type } }));
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page, 'tryexa');
    await page.route(/\/api\/library\?kind=try_on/, (r) => r.fulfill({ json: { hasMore: false, isAdmin: false, creators: [], clips: [] } }));
    await gotoTryOn(page);
    await page.getByRole('tab', { name: 'Ví dụ' }).click();
    const card = page.getByRole('group', { name: 'Ảnh thử đồ của công ty' }).getByRole('link', { name: 'Xem chi tiết ảnh mẫu' });
    const dialog = page.getByRole('dialog', { name: 'Chi tiết: Thử đồ' });
    await card.click();
    await expect(dialog).toBeVisible();
    const [open] = await zooms();
    expect(open!.transform).toMatch(/^translate\(.+\) scale\(0\.\d+\)$/); // it starts small, on the card
    expect(open!.opacity).toBe(0);
    await expect(dialog).toHaveCSS('transform', 'none'); // and ends at full size

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const [, leave] = await zooms();
    expect(leave!.duration).toBeLessThan(open!.duration);
    await expect(card).toBeFocused(); // the focus is back on the card

    const count = (await zooms()).length;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await card.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeFocused();
    expect(await zooms()).toHaveLength(count); // no flight either way
  } finally {
    await asAdmin((name) => page.request.delete(`/api/admin/samples/${name}`));
  }
});

test('a Library result opens by growing out of its card, and the close button takes it back', async ({ page }) => {
  const zooms = await watchZoom(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'member6');
  const id = await runViaApi(page);
  await expect
    .poll(async () => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs: { id: string; status: string }[] }).jobs.find((j) => j.id === id)?.status, { timeout: 60_000 })
    .toBe('succeeded');
  await page.goto('/library');
  const card = page.locator(`article[data-clip-id="${id}"]`);
  await card.getByRole('button', { name: 'Xem chi tiết' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const [open] = await zooms();
  expect(open!.transform).toMatch(/scale\(0\.\d+\)/);
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await zooms()).length).toBe(2);
  await expect(card.getByRole('button', { name: 'Xem chi tiết' })).toBeFocused();
});
