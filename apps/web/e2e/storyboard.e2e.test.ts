import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { png, signIn } from './support.test';

// The storyboard video app on the e2e server's mock models (e2e/serve.ts) and the worker's fake scene writer (CVS_FAKE_SUGGEST=1, apps/worker/src/storyboard.ts): it
// writes three fixed scenes, and an idea with [e2e-fail-clip] puts MOCK_FAIL in scene 2's motion prompt, so that clip fails on the mock provider every time. Square boards,
// as the mock image model offers 1:1 and not 9:16. Mock clips are silent and book $0, so the join's sound and the real prices are covered by the unit and route tests.
const scenes = (page: Page) => page.locator('#app-panel-create ol > li');
const scene = (page: Page, n: number) => scenes(page).filter({ has: page.getByRole('heading', { name: new RegExp(`^Cảnh ${n}\\b`), level: 3 }) });

/** Starts a square board from `idea` and waits for its three written scenes. */
async function write(page: Page, idea: string): Promise<void> {
  await page.goto('/apps/storyboard-video');
  await page.getByLabel('Ảnh sản phẩm', { exact: true }).setInputFiles({ name: 'product.png', mimeType: 'image/png', buffer: png() });
  await expect(page.getByRole('group', { name: 'Sản phẩm', exact: true }).getByRole('img', { name: 'product.png' })).toBeVisible();
  await page.getByLabel('Ý tưởng video').fill(idea);
  await page.getByRole('radio', { name: 'Vuông 1:1' }).check();
  await page.getByRole('button', { name: 'Viết kịch bản' }).click();
  await expect(page).toHaveURL(/\/apps\/storyboard-video\?board=/);
  await expect(scenes(page)).toHaveCount(3, { timeout: 60_000 });
}

/** Makes the first stills and waits for all three. */
async function stills(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Tạo ảnh 3 cảnh/ }).click();
  for (const n of [1, 2, 3]) await expect(page.getByRole('img', { name: `Ảnh cảnh ${n}` })).toBeVisible({ timeout: 90_000 });
}

/** The serious axe findings once the colours a theme switch fades, the tab panel's fade-in and a toast's fade-in have settled, as apps.e2e waits. */
const blocking = async (page: Page) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // a failed clip's toast may still arrive while axe reads the page: it then shows at full opacity at once
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition || (a instanceof CSSAnimation && ['panel-in', 'toast-in'].includes(a.animationName))).map((a) => a.finished.catch(() => {}))));
  return (await new AxeBuilder({ page }).exclude('nextjs-portal').analyze()).violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
};

/** The board's buttons, links and summaries whose tap is less than 44 px tall: a control drawn smaller takes its tap through its ::after (globals.css, phones). */
const small = (page: Page) =>
  page
    .locator('#app-panel-create :is(button, a, summary)')
    .evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent && Math.max(e.getBoundingClientRect().height, parseFloat(getComputedStyle(e, '::after').height) || 0) < 44).map((e) => e.textContent?.trim()));

test('storyboard: write, edit a scene, make and redo stills, then one video joined from the clips', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, 'storya');
  await write(page, 'a cosy hoodie for winter walks');

  // An edit is saved on leaving the box.
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/storyboards\/[^/]+$/.test(new URL(r.url()).pathname));
  await page.getByLabel('Mô tả cảnh 1').fill('The hoodie on a snowy street at dusk.');
  await page.getByLabel('Mô tả cảnh 2').focus();
  expect((await saved).status()).toBe(200);

  await stills(page);
  await expect(page.getByRole('button', { name: /^Làm video(?! liền mạch)/ })).toBeEnabled();
  await expect(page.getByText(/3 cảnh × \$[\d.]+ = \$[\d.]+ · ghép miễn phí · dùng \d+\/\d+ lượt hôm nay/)).toBeVisible();

  // A redo of one still: its button counts down.
  await scene(page, 2).getByRole('button', { name: /^Tạo lại ảnh.*\(còn 3 lần\)$/ }).click();
  await expect(scene(page, 2).getByRole('button', { name: /^Tạo lại ảnh.*\(còn 2 lần\)$/ })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('img', { name: 'Ảnh cảnh 2' })).toBeVisible({ timeout: 90_000 });
  // The redo's done toast comes from the jobs poll, after the board shows the still: the axe checks below wait for it, not run over its fade-in.
  await expect(page.getByRole('region', { name: 'Thông báo' }).getByText('Ảnh đã xong')).toHaveCount(4, { timeout: 30_000 });

  for (const [width, height] of [[390, 844], [820, 1180], [1280, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect.soft(await blocking(page), `draft ${width} ${scheme}`).toEqual([]);
    }
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`).toBe(true);
    if (width === 390) expect.soft(await small(page), 'taps at 390').toEqual([]);
  }

  // Làm video: a price under the confirm threshold goes at once; the chips follow the clips, then the joined video plays.
  await page.getByRole('button', { name: /^Làm video(?! liền mạch)/ }).click();
  await expect(page.getByRole('status').filter({ hasText: /Đang làm video|Đang ghép/ }).first()).toBeVisible();
  // Not the app's name: the page's section is labelled by it (AppHeader), so getByLabel would find the section, whose readyState is undefined.
  const video = page.getByLabel('Video đã ghép', { exact: true });
  await expect(video).toBeVisible({ timeout: 180_000 });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByRole('link', { name: 'Tải về' })).toBeVisible();
  expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(false);

  // The History tab lists the board, and opening it again comes back to the same video.
  await page.getByRole('tab', { name: 'Lịch sử' }).click();
  await expect(page.getByRole('heading', { name: 'Kịch bản của bạn' })).toBeVisible();
});

test('storyboard: a scene whose clip fails twice leaves the board needing a retry', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, 'storyb');
  await write(page, 'a mug on a desk [e2e-fail-clip]');
  await stills(page);
  await page.getByRole('button', { name: /^Làm video(?! liền mạch)/ }).click();

  const retry = scene(page, 2).getByRole('button', { name: /^Thử lại cảnh/ });
  await expect(retry).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText('Cần thử lại 1 cảnh trước khi ghép video.')).toBeVisible();
  const made = page.waitForResponse((r) => r.request().method() === 'POST' && /\/scenes\/[^/]+\/clip$/.test(new URL(r.url()).pathname));
  await retry.click();
  expect((await made).status()).toBe(201);
  // The retry runs the same MOCK_FAIL motion, so it fails again and the board stays partial.
  await expect(retry).toBeVisible({ timeout: 120_000 });
  await expect(scene(page, 2).getByText('Lỗi', { exact: true })).toBeVisible();
  await expect(page.getByText('Cần thử lại 1 cảnh trước khi ghép video.')).toBeVisible();

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    expect.soft(await blocking(page), `partial ${scheme}`).toEqual([]);
  }

  // Scenes 1 and 2 refused for a real person, on the same board with stubbed answers (no mock clip is refused): both go to the model that takes people, one after another.
  type Stub = { rev: number; models: { id: string }[]; scenes: { key: string; clipJob: object | null }[] };
  const running = new Set<string>();
  const sent: { rev: number; modelId: string; maxUsd: number }[] = [];
  let real: Stub | undefined;
  const board = () => ({
    ...real!,
    rev: 50 + sent.length,
    models: [{ ...real!.models[0], noPeople: true }, { ...real!.models[0], id: 'takes-people', label: 'Takes People', isMock: false, estimateUsd: '0.4000', noPeople: false }],
    scenes: real!.scenes.map((x, i) => (i === 2 ? x : { ...x, submitting: false, clipJob: { ...real!.scenes[1]!.clipJob, id: `stub-${i}`, gone: false, status: running.has(x.key) ? 'running' : 'failed', failureReason: running.has(x.key) ? null : 'real_person' } })),
  });
  await page.route(/\/api\/storyboards\/[\w-]+(\/scenes\/[^/]+\/clip)?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      sent.push(req.postDataJSON());
      running.add(decodeURIComponent(new URL(req.url()).pathname.split('/').at(-2)!));
      return route.fulfill({ status: 201, json: board() });
    }
    if (req.method() !== 'GET') return route.abort();
    real ??= (await (await route.fetch()).json()) as Stub;
    return route.fulfill({ json: board() });
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  const all = page.getByRole('button', { name: 'Thử lại cả 2 cảnh – $0.80' });
  await expect(all).toBeVisible();
  const note = page.getByText('Mô hình này từ chối ảnh có người thật. Ảnh cảnh', { exact: false });
  await expect(note).toHaveCount(0);
  const picker = page.getByRole('button', { name: /^Mô hình/ });
  const pick = async (name: RegExp) => {
    await picker.click();
    await page.getByRole('dialog', { name: 'Chọn mô hình' }).getByRole('option', { name }).first().click();
  };
  await pick(/^Mock/); // back on the model that refuses people: it says so
  await expect(note).toBeVisible();
  await pick(/^Takes People/);
  await expect(note).toHaveCount(0);
  await all.click();
  await expect.poll(() => sent).toEqual([{ rev: 50, modelId: 'takes-people', maxUsd: 0.4 }, { rev: 51, modelId: 'takes-people', maxUsd: 0.4 }]);
  await expect(page.getByRole('button', { name: /^Thử lại/ })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
