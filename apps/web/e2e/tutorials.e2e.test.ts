// The tutorial videos: a tool's About tab and the tutorials page show a video with sound once its sample is uploaded, and nothing before;
// a large play button over the poster starts it, then the native controls take over.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './support.test';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../public/fixtures/examples/${name}`, import.meta.url)));

/** Answers as if an Admin had uploaded these samples: the e2e bucket holds none. The list answers only once `gate` is open, when given. */
async function withSamples(page: Page, names: string[], gate?: Promise<void>): Promise<void> {
  await page.route('**/api/samples', async (r) => {
    await gate;
    return r.fulfill({ json: { samples: [...((await (await r.fetch()).json()) as { samples: object[] }).samples, ...names.map((name) => ({ name, bytes: 1, version: 'v1' }))] } });
  });
  for (const name of names) {
    const type = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.vtt') ? 'text/vtt' : 'image/jpeg';
    const body = type === 'text/vtt' ? 'WEBVTT\n\n00:00.000 --> 00:01.000\nThử đồ\n' : fixture(type === 'video/mp4' ? 'example-1.mp4' : 'example-1.jpg');
    await page.route(new RegExp(`/api/samples/${name.replace('.', '\\.')}(\\?|$)`), (r) => r.fulfill({ body, contentType: type }));
  }
}

test('a tutorial tops the Try On About and the Hướng dẫn page once uploaded, with sound behind a play button; before that only the titles and links show', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'tutor');
  await page.goto('/try-on');
  await page.getByRole('tab', { name: 'Giới thiệu' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Thử đồ trên người mẫu' })).toBeVisible();
  await expect(page.locator('.about-video')).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Hướng dẫn' }).click();
  await expect(page).toHaveURL(/\/tutorials$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Hướng dẫn' })).toBeVisible();
  // The Phân tích section follows the sidebar's flag (off on CI).
  const analyze = (await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Phân tích' }).count()) > 0;
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Thử đồ', 'Tạo ảnh', 'Tạo video', 'Marketing Studio', 'Điều khiển chuyển động', ...(analyze ? ['Phân tích'] : [])]);
  await expect(page.getByRole('link', { name: 'Mở Điều khiển chuyển động' })).toHaveAttribute('href', '/apps/motion-control');
  await expect(page.getByRole('link', { name: 'Mở Thử đồ' })).toHaveAttribute('href', '/try-on');
  await expect(page.locator('.about-video')).toHaveCount(0);

  await withSamples(page, ['tutorial-tour.mp4', 'tutorial-try-on.mp4', 'tutorial-try-on.jpg', 'tutorial-try-on.vtt']);
  await page.reload();
  const videos = page.locator('.about-video video');
  await expect(videos).toHaveCount(2); // the tour and Try On; Tạo ảnh and Tạo video have none uploaded
  await expect(videos.first()).toHaveAccessibleName('Video hướng dẫn: Làm quen với CVS');
  const tryOn = videos.nth(1);
  await expect(tryOn).toHaveAttribute('src', '/api/samples/tutorial-try-on.mp4?v=v1');
  await expect(tryOn).toHaveAttribute('poster', '/api/samples/tutorial-try-on.jpg?v=v1');
  const state = () => tryOn.evaluate((v: HTMLVideoElement) => ({ controls: v.controls, muted: v.muted, autoplay: v.autoplay, loop: v.loop }));
  expect(await state()).toEqual({ controls: false, muted: false, autoplay: false, loop: false }); // the play button first
  // Captions from the uploaded .vtt, off until the viewer turns them on (the clips burn theirs in); the tour has none.
  await expect(tryOn.locator('track')).toHaveAttribute('src', '/api/samples/tutorial-try-on.vtt?v=v1');
  expect(await tryOn.locator('track').evaluate((t: HTMLTrackElement) => [t.kind, t.srclang, t.label, t.default])).toEqual(['captions', 'vi', 'Tiếng Việt', false]);
  await expect(videos.first().locator('track')).toHaveCount(0);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {}))));
    expect((await new AxeBuilder({ page }).exclude('nextjs-portal').analyze()).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]); // as e2e/a11y
  }
  // The play button starts the video with sound and hands the keyboard to the player's own controls.
  const play = page.getByRole('button', { name: 'Phát video hướng dẫn: Thử đồ trên người mẫu' });
  await play.press('Enter');
  await expect(play).toHaveCount(0);
  expect(await state()).toEqual({ controls: true, muted: false, autoplay: false, loop: false });
  await expect(tryOn).toBeFocused();
  await expect.poll(() => tryOn.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);

  // The same sample in the tool's About, under the title, lead and update date and before the first section.
  await page.getByRole('link', { name: 'Mở Thử đồ' }).click();
  await page.getByRole('tab', { name: 'Giới thiệu' }).click();
  const about = page.locator('article.about');
  await expect(about.locator('> .about-video video')).toHaveAttribute('src', '/api/samples/tutorial-try-on.mp4?v=v1');
  await expect(about.locator('> *').nth(2)).toHaveClass('about-updated');
  await expect(about.locator('> *').nth(3)).toHaveClass('about-video');
  await expect(about.locator('.about-updated a')).toHaveAttribute('href', '/changelog');
  await expect(about.locator('.about-updated a')).toHaveText(/^Cập nhật [0-9]{2}[/][0-9]{2}[/][0-9]{4}$/);

  // A phone keeps the video inside the column at 16:9.
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(about.locator('.about-video video')).toBeVisible();
  const box = (await about.locator('.about-video video').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.02);
});

test('a phone plays the vertical cut in a centred 9:16 box no taller than 75svh that holds its place while the sample list loads; a wider screen keeps 16:9', async ({ page }) => {
  await signIn(page, 'tutor');
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  await withSamples(page, ['tutorial-try-on.mp4', 'tutorial-try-on.jpg', 'tutorial-try-on-9x16.mp4', 'tutorial-try-on-9x16.jpg', 'tutorial-try-on-9x16.vtt'], gate);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/try-on');
  await page.getByRole('tab', { name: 'Giới thiệu' }).click();
  const figure = page.locator('article.about > .about-video');
  await expect(figure).toHaveAttribute('aria-hidden', 'true'); // the list has not answered: the empty box stands in
  const held = (await figure.boundingBox())!;
  await page.evaluate(() => {
    const w = window as unknown as { cls: number };
    w.cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.cls += e.value;
    }).observe({ type: 'layout-shift' });
  });
  open();
  const video = figure.locator('video');
  await expect(video).toHaveAttribute('src', '/api/samples/tutorial-try-on-9x16.mp4?v=v1');
  await expect(video).toHaveAttribute('poster', '/api/samples/tutorial-try-on-9x16.jpg?v=v1');
  await expect(video.locator('track')).toHaveAttribute('src', '/api/samples/tutorial-try-on-9x16.vtt?v=v1');
  const box = (await figure.boundingBox())!;
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(box[k] - held[k]), `${k}: ${JSON.stringify({ held, box })}`).toBeLessThan(0.5); // the video arrives in the box the stand-in held
  expect(Math.abs(box.width / box.height - 9 / 16)).toBeLessThan(0.02);
  expect(box.height).toBeLessThanOrEqual(844 * 0.75 + 1);
  expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(1);
  expect(await page.evaluate(() => (window as unknown as { cls: number }).cls)).toBeLessThan(0.01);

  // A wider screen plays the 16:9 files, and a phone again the vertical ones.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(video).toHaveAttribute('src', '/api/samples/tutorial-try-on.mp4?v=v1');
  await expect(video).toHaveAttribute('poster', '/api/samples/tutorial-try-on.jpg?v=v1');
  await expect(video.locator('track')).toHaveCount(0);
  const wide = (await figure.boundingBox())!;
  expect(Math.abs(wide.width / wide.height - 16 / 9)).toBeLessThan(0.02);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(video).toHaveAttribute('src', '/api/samples/tutorial-try-on-9x16.mp4?v=v1');
});
