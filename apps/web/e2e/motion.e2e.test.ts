import { expect, type Page, test } from '@playwright/test';
import { png, signIn } from './support.test';

// The 2026-11-18 motion pass: a dialog fades in at its final box, a not-ready Run is a readable grey, a ready one lights up, and a press shrinks a control.
const luminance = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const contrast = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
const rgb = (css: string) => css.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);

const openGuide = async (page: Page) => {
  // The opacity and scale showModal() starts from, read in the same task, before the first frame.
  await page.evaluate(() => {
    const open = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function showModal() {
      open.call(this);
      const style = getComputedStyle(this);
      (window as unknown as { entered: object }).entered = { opacity: Number(style.opacity), scale: style.scale };
    };
  });
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('button', { name: 'Chọn công cụ nào?' }).click();
  return page.getByRole('dialog', { name: 'Chọn công cụ nào?' });
};
const entered = (page: Page) => page.evaluate(() => (window as unknown as { entered: { opacity: number; scale: string } }).entered);

for (const scheme of ['light', 'dark'] as const) {
  test.describe(scheme, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await signIn(page, 'motion');
    });

    test('a dialog fades in at its final centred box, unscaled from the first frame', async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      const guide = await openGuide(page);
      await expect(guide).toBeVisible();
      const start = await entered(page);
      expect(start.opacity).toBeLessThan(1);
      expect(start.scale).toBe('none'); // only the opacity moves, so nothing in the dialog changes size or place while it opens
      // Settled: opaque, nothing still running, and the box is the CSS width (52rem) centred on the screen.
      await expect.poll(() => guide.evaluate((el) => el.getAnimations().length)).toBe(0);
      expect(await guide.evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).scale])).toEqual(['1', 'none']);
      const box = (await guide.boundingBox())!;
      expect(box.width).toBe(832);
      expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThanOrEqual(1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
    });

    test('a dialog opens straight to its final state under reduced motion', async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const guide = await openGuide(page);
      await expect(guide).toBeVisible();
      expect(await entered(page)).toEqual({ opacity: 1, scale: 'none' });
      expect(await guide.evaluate((el) => el.getAnimations().length)).toBe(0);
    });

    test('Run is a grey the label reads on until the form is complete, then switches to the brand colour at once', async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      const run = page.getByRole('button', { name: 'Tạo video' });
      await expect(run).toBeDisabled();
      const colours = () => run.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, fg: getComputedStyle(el).color, opacity: getComputedStyle(el).opacity }));
      const off = await colours();
      expect(off.opacity).toBe('1');
      expect(off.bg).not.toBe('rgb(220, 38, 38)');
      expect(contrast(rgb(off.fg), rgb(off.bg))).toBeGreaterThanOrEqual(4.5);
      // The reason line stays and still describes the button.
      await expect(run).toHaveAccessibleDescription(/\S/);
      // A press on a disabled control does not shrink it.
      const b = (await run.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      expect(await run.evaluate((el) => getComputedStyle(el).scale)).toBe('none');
      await page.mouse.up();
      await page.mouse.move(0, 0); // off Run, so the ready colour below is not its hover colour

      await page.getByLabel('Ảnh sản phẩm').setInputFiles({ name: 'run.png', mimeType: 'image/png', buffer: png() });
      await page.getByLabel('Mô tả chuyển động').fill('Slow turn of the shirt.');
      await expect(run).toBeEnabled();
      // A switch, not a fade: a fade from the grey passes frames under 4.5:1 (white on a half-red), so right away it is the brand colour at full contrast.
      expect(await run.evaluate((el) => getComputedStyle(el).transitionProperty.includes('background-color'))).toBe(false);
      const on = await colours();
      expect(on.bg).toBe('rgb(220, 38, 38)');
      expect(contrast(rgb(on.fg), rgb(on.bg))).toBeGreaterThanOrEqual(4.5);
    });

    test('a press shrinks an enabled control to 0.97 and lets go on release', async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      const control = page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('button', { name: 'Chọn công cụ nào?' });
      const b = (await control.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await expect.poll(() => control.evaluate((el) => getComputedStyle(el).scale)).toBe('0.97');
      await page.mouse.move(0, 0); // let go away from the control, so no click opens the dialog
      await page.mouse.up();
      await expect.poll(() => control.evaluate((el) => getComputedStyle(el).scale)).toBe('none');
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      expect(await control.evaluate((el) => getComputedStyle(el).scale)).toBe('none');
      await page.mouse.move(0, 0);
      await page.mouse.up();
    });
  });
}

// A tool page's tab panel fades in as it shows (opacity, the fast duration), after a switch that lands in the click itself; under reduced motion it shows at once.
test('a tab panel fades in at the fast duration once the tab has switched, at 1440 and 390 px, and not under reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await signIn(page, 'motion');
  // The duration of every panel fade that starts, read later from the log, as a 150 ms fade can end before a check looks.
  await page.evaluate(() => {
    const w = window as unknown as { fades: string[] };
    w.fades = [];
    document.addEventListener('animationstart', (e) => void (e.animationName === 'panel-in' && w.fades.push(getComputedStyle(e.target as Element).animationDuration)));
  });
  const fades = () => page.evaluate(() => (window as unknown as { fades: string[] }).fades.splice(0));
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  await tab('Lịch sử').click();
  expect(await tab('Lịch sử').getAttribute('aria-selected')).toBe('true'); // no frame's wait: the next action reaches the new panel
  await expect.poll(() => page.evaluate(() => (window as unknown as { fades: string[] }).fades.length)).toBeGreaterThan(0);
  expect(new Set(await fades())).toEqual(new Set(['0.15s']));

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await frames();
  await fades(); // a History child that mounted late, before the switch to reduce
  await tab('Ví dụ').click();
  expect(await tab('Ví dụ').getAttribute('aria-selected')).toBe('true');
  await frames();
  expect(await fades()).toEqual([]);
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSAnimation && a.animationName === 'panel-in').length)).toBe(0);

  // On a phone the form is a tab of its own, and it fades in as it shows again.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tab('Tạo')).toBeVisible();
  await frames();
  await fades(); // the panels the narrower layout showed
  await tab('Tạo').click();
  expect(await tab('Tạo').getAttribute('aria-selected')).toBe('true');
  await expect.poll(() => page.evaluate(() => (window as unknown as { fades: string[] }).fades.length)).toBeGreaterThan(0);
  expect(new Set(await fades())).toEqual(new Set(['0.15s']));
});
