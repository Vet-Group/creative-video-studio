// Motion parity (docs/UI-MOTION-PARITY.md, acceptance 3): the Examples clips really play from real video files, and the playback rules hold.
// A poster is never evidence of motion, so these specs read currentTime and decoded frames from the video elements.
// With a mouse the Examples tiles wait for it (owner, 2026-11-09); the autoplay rules below run on a phone, where every visible clip still plays.
// Under reduced motion no loop plays until the member presses Phát video xem trước in the account menu (owner, 2026-11-28; WCAG 2.2.2); e2e/motion-polish covers the switch itself.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { EXAMPLES } from '../src/lib/examples';
import { modelButton, select, signIn } from './support.test';

const CLIPS = EXAMPLES.length;

async function openExamples(page: Page, size = { width: 1440, height: 1400 }): Promise<Locator> {
  await page.setViewportSize(size);
  await signIn(page, 'member6');
  await expect(modelButton(page)).toContainText('Mock E2E');
  await page.getByRole('tab', { name: 'Ví dụ' }).click();
  const videos = page.locator('.masonry video');
  await expect(videos).toHaveCount(CLIPS);
  return videos;
}

const tile = (page: Page, n: number) => page.locator('.masonry li.example').nth(n);
const playing = (videos: Locator) => videos.evaluateAll((vs) => vs.filter((v) => !(v as HTMLVideoElement).paused).length);
/** The clips at least a quarter on screen, the share Preview waits for before it plays. */
const inView = (videos: Locator) =>
  videos.evaluateAll((vs) =>
    vs.filter((v) => {
      const r = v.getBoundingClientRect();
      return r.height > 0 && (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / r.height >= 0.25;
    }).length,
  );
const frames = (video: Locator) => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames);
/** The loops stay on their poster: still paused at the start after a wait long enough for an autoplay to have begun. */
const stays = async (page: Page, video: Locator) => {
  await page.waitForTimeout(700);
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused && v.currentTime === 0)).toBe(true);
};
const resumeLoops = async (page: Page) => {
  await page.getByRole('button', { name: /^Tài khoản:/ }).click();
  await page.getByRole('menuitem', { name: 'Phát video xem trước' }).click();
};
const evidence = (what: string, data: Record<string, unknown>) => console.info(`[playback] ${what} ${JSON.stringify(data)}`);

test('C1: example clips load from valid sources and move: readyState, currentTime and decoded frames advance', async ({ page }) => {
  const sources: { url: string; status: number }[] = [];
  page.on('response', (r) => r.url().includes('/fixtures/examples/') && r.url().endsWith('.mp4') && sources.push({ url: new URL(r.url()).pathname, status: r.status() }));
  const videos = await openExamples(page);
  const first = videos.first();
  await tile(page, 0).hover(); // the tile: its caption button lies over the clip

  await expect.poll(() => first.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
  expect(await first.evaluate((v: HTMLVideoElement) => v.error)).toBeNull();
  const f0 = await frames(first);
  await expect.poll(() => first.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await expect.poll(() => frames(first)).toBeGreaterThan(f0 + 5);

  const t = await first.evaluate((v: HTMLVideoElement) => ({ readyState: v.readyState, currentTime: v.currentTime, paused: v.paused, muted: v.muted, loop: v.loop, frames: v.getVideoPlaybackQuality().totalVideoFrames }));
  expect(t.muted && t.loop && !t.paused).toBe(true);
  evidence('first clip moves', { ...t, framesBefore: f0, sources: sources.length });
  expect(sources.length).toBeGreaterThan(0);
  expect(sources.every((s) => s.status === 200 || s.status === 206)).toBe(true);
});

test('with a mouse no example loads its clip until the mouse rests on it, and it pauses when the mouse leaves', async ({ page }) => {
  const clips: string[] = [];
  page.on('request', (r) => r.url().includes('/fixtures/examples/') && r.url().endsWith('.mp4') && clips.push(new URL(r.url()).pathname));
  const videos = await openExamples(page);
  await expect.poll(() => videos.evaluateAll((vs) => vs.every((v) => (v as HTMLVideoElement).poster !== ''))).toBe(true);
  await page.waitForTimeout(500); // long enough for an autoplay to have started
  expect(await playing(videos)).toBe(0);
  expect(clips).toEqual([]);

  const second = videos.nth(1);
  await tile(page, 1).hover();
  await expect.poll(() => second.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
  expect(await playing(videos)).toBe(1);
  await page.mouse.move(0, 0);
  await expect.poll(() => playing(videos)).toBe(0);
  evidence('hover plays one', { clips: CLIPS, requested: new Set(clips).size });
});

test.describe('on a phone', () => {
  test.use({ isMobile: true, hasTouch: true });

  test('every example on screen plays at once, as on the reference site', async ({ page }) => {
    const videos = await openExamples(page);
    const shown = await inView(videos);
    expect(shown).toBeGreaterThan(4); // more than the old cap of 4
    await expect.poll(() => playing(videos)).toBe(shown);
    evidence('all visible play', { clips: CLIPS, shown });
  });

  test('a clip scrolled out of view pauses and plays again when it returns', async ({ page }) => {
    const videos = await openExamples(page, { width: 1440, height: 400 });
    const first = videos.first();
    await expect.poll(() => first.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const box = (await first.boundingBox())!;
    expect(box.y + box.height).toBeLessThan(0); // the clip is fully off screen
    await expect.poll(() => first.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    evidence('off-screen pause', { bottom: Math.round(box.y + box.height), paused: true });

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => first.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  });

  test('a hidden tab pauses every clip and a shown tab resumes them', async ({ page }) => {
    const videos = await openExamples(page);
    const shown = await inView(videos);
    await expect.poll(() => playing(videos)).toBe(shown);
    const setVisibility = (state: 'hidden' | 'visible') =>
      page.evaluate((s) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);

    await setVisibility('hidden');
    await expect.poll(() => playing(videos)).toBe(0);
    await setVisibility('visible');
    await expect.poll(() => playing(videos)).toBe(shown);
  });

  test('C2: a broken source keeps a poster-sized placeholder, not a gap', async ({ page }) => {
    // The first tile is on screen at once, so its broken source is hit at once.
    await page.route('**/fixtures/examples/example-1.mp4', (r) => r.fulfill({ status: 404, body: 'gone' }));
    const videos = await openExamples(page);
    const placeholder = page.getByRole('img', { name: /Cận cảnh lấp lánh: không tải được video/ });
    await expect(placeholder).toBeVisible();
    const box = (await placeholder.boundingBox())!;
    expect(box.width).toBeGreaterThan(50);
    expect(Math.abs(box.width / box.height - 180 / 320)).toBeLessThan(0.02); // the clip's own aspect ratio
    // The others still play.
    await expect.poll(() => playing(videos)).toBeGreaterThan(0);
    evidence('broken source', { width: box.width, height: box.height });
  });

  test('with reduced motion no example plays and none has a play button; Phát video xem trước then starts those on screen', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const videos = await openExamples(page);
    await page.waitForTimeout(700); // long enough for an autoplay to have started
    expect(await playing(videos)).toBe(0);
    await expect(page.getByRole('button', { name: /^Phát / })).toHaveCount(0);
    await resumeLoops(page);
    await expect.poll(() => videos.first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    expect(await playing(videos)).toBe(await inView(videos));
  });

  test('C2: when the browser blocks autoplay each clip shows a play button, and pressing it plays', async ({ page }) => {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      let allowed = false;
      document.addEventListener('click', (e) => e.target instanceof Element && e.target.closest('.preview-play') && (allowed = true), true);
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        return allowed ? play.call(this) : Promise.reject(new DOMException('blocked', 'NotAllowedError'));
      };
    });
    const videos = await openExamples(page);
    const buttons = page.getByRole('button', { name: /^Phát / });
    await expect(buttons).toHaveCount(CLIPS);
    expect(await playing(videos)).toBe(0);

    await buttons.first().click();
    await expect.poll(() => videos.first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  });
});

test('the preset banner keeps looping when another preset swaps its clip in place', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, 'member6');
  await page.goto('/create?preset=gentle-push-in'); // the free prompt has no clip of its own here
  await expect(page.locator('.banner')).toHaveAttribute('aria-busy', 'false');
  const banner = page.locator('.banner video');
  const moving = () => banner.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0);
  await expect.poll(moving).toBe(true);
  const before = await banner.getAttribute('src');
  await page.getByRole('button', { name: 'Chọn mẫu chuyển động khác' }).click();
  await page.getByRole('list', { name: 'Danh sách mẫu chuyển động' }).getByRole('button', { name: 'Xoay chậm tại chỗ', exact: true }).click();
  await expect(banner).not.toHaveAttribute('src', before!); // the same element, a new source
  await expect.poll(moving).toBe(true);
});

test('with reduced motion the Create banner, the preset picker and the Explore prompt grid stay on their posters until Phát video xem trước', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'member6');
  await page.goto('/create?preset=gentle-push-in');
  const banner = page.locator('.banner video');
  await stays(page, banner);
  await page.getByRole('button', { name: 'Chọn mẫu chuyển động khác' }).click();
  const picked = page.getByRole('list', { name: 'Danh sách mẫu chuyển động' }).locator('.preset-card', { hasText: 'Xoay chậm tại chỗ' }).locator('video');
  await picked.scrollIntoViewIfNeeded(); // below the POD section, where a loop would play once it is in view
  await stays(page, picked);
  await page.keyboard.press('Escape');

  await page.goto('/explore');
  const tile = page.getByRole('list', { name: 'Mẫu chuyển động' }).getByRole('link', { name: 'Xoay chậm tại chỗ' }).locator('video');
  await tile.scrollIntoViewIfNeeded();
  await stays(page, tile);
  await resumeLoops(page);
  await expect.poll(() => tile.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
});

test('with reduced motion the Explore model and feature cards and the Apps cards and header stay on their posters until Phát video xem trước', async ({ page }) => {
  // The test server has no samples, so the admin uploads the fixture clip under the slot names first and removes them afterwards.
  const clip = readFileSync(fileURLToPath(new URL('../public/fixtures/examples/example-1.mp4', import.meta.url)));
  const names = ['model-mock-e2e.mp4', 'app-character-swap.mp4', 'feature-try-on.mp4'];
  const asAdmin = async (each: (name: string) => Promise<{ ok(): boolean }>) => {
    await page.context().clearCookies();
    await signIn(page, 'admin');
    for (const name of names) expect((await each(name)).ok()).toBe(true);
    await page.context().clearCookies();
  };
  await asAdmin((name) => page.request.put(`/api/admin/samples/${name}`, { data: clip, headers: { 'content-type': 'video/mp4' } }));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, 'member6');
    const moves = (video: Locator) => expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);

    await page.goto('/explore');
    const model = page.getByRole('list', { name: 'Mô hình' }).getByRole('link', { name: /Mock E2E/ }).locator('video');
    await model.scrollIntoViewIfNeeded();
    await stays(page, model);
    const feature = page.getByRole('list', { name: 'Công cụ' }).locator('a[href="/try-on"] video');
    await feature.scrollIntoViewIfNeeded();
    await stays(page, feature);

    await page.goto('/apps');
    const card = page.getByRole('list', { name: 'Danh sách ứng dụng' }).locator('a[href="/apps/character-swap"] video');
    await card.scrollIntoViewIfNeeded();
    await stays(page, card);

    await page.goto('/apps/character-swap');
    await stays(page, page.locator('.head-loop video'));
    await resumeLoops(page); // the choice is the device's, so the next pages play at once
    await moves(page.locator('.head-loop video'));
    await page.goto('/apps');
    await card.scrollIntoViewIfNeeded();
    await moves(card);
  } finally {
    await asAdmin((name) => page.request.delete(`/api/admin/samples/${name}`));
  }
});

test('with reduced motion the About clips stay on their posters until Phát video xem trước: a step tile and the result loop under the steps', async ({ page }) => {
  const clip = readFileSync(fileURLToPath(new URL('../public/fixtures/examples/example-1.mp4', import.meta.url)));
  const names = ['about-create-step-1.mp4', 'about-create-loop.mp4'];
  const asAdmin = async (each: (name: string) => Promise<{ ok(): boolean }>) => {
    await page.context().clearCookies();
    await signIn(page, 'admin');
    for (const name of names) expect((await each(name)).ok()).toBe(true);
    await page.context().clearCookies();
  };
  await asAdmin((name) => page.request.put(`/api/admin/samples/${name}`, { data: clip, headers: { 'content-type': 'video/mp4' } }));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page, 'member6');
    await page.goto('/create');
    await page.getByRole('tab', { name: 'Giới thiệu' }).click();
    const moves = (video: Locator) => expect.poll(async () => { await video.scrollIntoViewIfNeeded(); return video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0); }).toBe(true);
    await stays(page, page.locator('.about-media video').first());
    await stays(page, page.locator('.about-loop video'));
    await resumeLoops(page);
    await moves(page.locator('.about-media video').first());
    await moves(page.locator('.about-loop video'));
  } finally {
    await asAdmin((name) => page.request.delete(`/api/admin/samples/${name}`));
  }
});

test('with reduced motion the Marketing format header and the hook and location pickers stay on their posters until Phát video xem trước; a chosen hook shows its still', async ({ page }) => {
  const clip = readFileSync(fileURLToPath(new URL('../public/fixtures/examples/example-1.mp4', import.meta.url)));
  const still = readFileSync(fileURLToPath(new URL('../public/fixtures/examples/example-1.jpg', import.meta.url)));
  const files: [string, Buffer, string][] = [['marketing-format-ugc.mp4', clip, 'video/mp4'], ['marketing-hook-blizzard.mp4', clip, 'video/mp4'], ['marketing-hook-blizzard.jpg', still, 'image/jpeg'], ['marketing-location-gym.mp4', clip, 'video/mp4']];
  const asAdmin = async (each: (name: string, data: Buffer, type: string) => Promise<{ ok(): boolean }>) => {
    await page.context().clearCookies();
    await signIn(page, 'admin');
    for (const [name, data, type] of files) expect((await each(name, data, type)).ok()).toBe(true);
    await page.context().clearCookies();
  };
  await asAdmin((name, data, type) => page.request.put(`/api/admin/samples/${name}`, { data, headers: { 'content-type': type } }));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page, 'member6');
    await page.goto('/marketing-studio');
    const moves = (video: Locator) => expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
    await stays(page, page.locator('.head-loop video'));

    const hookBox = page.getByRole('button', { name: /^Hook/ });
    await hookBox.click();
    const hooks = page.getByRole('dialog', { name: 'Chọn hook' });
    await stays(page, hooks.getByRole('option', { name: 'Bão tuyết', exact: true }).locator('video'));
    await hooks.getByRole('option', { name: 'Bão tuyết', exact: true }).click();
    await expect(hookBox.locator('img')).toHaveAttribute('src', '/api/samples/marketing-hook-blizzard.jpg');
    await expect(hookBox.locator('video')).toHaveCount(0);

    await page.getByRole('button', { name: /^Bối cảnh/ }).click();
    const place = page.getByRole('dialog', { name: 'Chọn bối cảnh' }).getByRole('option', { name: 'Phòng tập', exact: true }).locator('video');
    await stays(page, place);
    await page.keyboard.press('Escape');
    await resumeLoops(page);
    await page.getByRole('button', { name: /^Bối cảnh/ }).click();
    await moves(place);
  } finally {
    await asAdmin((name) => page.request.delete(`/api/admin/samples/${name}`));
  }
});
