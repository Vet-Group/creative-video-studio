import { expect, type Page, test } from '@playwright/test';
import sharp from 'sharp';
import { signIn } from './support.test';

// The paint-to-fix app on the real Bria GenFill row (migration 0137, fal: the page shows its $0.04, and the e2e worker has no fal adapter, so a Run is posted, stored and released): the member
// opens the painter on an uploaded photo, paints a stroke with the mouse, and "Xong" puts the mask, white where painted and the photo's own size, in the second slot.
const runButton = (page: Page) => page.getByRole('button', { name: /^Chạy(?! lại)/ }); // not a History card's rerun button
const reason = (page: Page) => page.locator('.form-message').getByRole('status');
const photoSlot = (page: Page) => page.getByRole('group', { name: 'Ảnh cần sửa', exact: true });
const maskSlot = (page: Page) => page.getByRole('group', { name: 'Vùng cần sửa', exact: true });

test('area fix: the mask slot waits for the photo, the painter paints a mask the photo’s size, and a Run sends the photo, the mask, the optional right design and the member’s words as they are', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'areaa');
  await page.goto('/apps');
  await page.getByRole('list', { name: 'Danh sách ứng dụng' }).getByRole('link').filter({ hasText: 'Sửa bằng cọ' }).click();
  await expect(page).toHaveURL(/\/apps\/area-fix$/);

  // Before a photo: both slots, the painter's button off, Run waiting for the photo; the prompt is required, so its box carries no optional note.
  await expect(photoSlot(page)).toBeVisible();
  await expect(maskSlot(page)).toBeVisible();
  await expect(maskSlot(page).getByRole('button', { name: 'Thêm ảnh trước, rồi tô lên chỗ cần sửa' })).toBeDisabled();
  await expect(reason(page)).toHaveText('Tải lên ảnh: Ảnh cần sửa.');
  await expect(runButton(page)).toBeDisabled();
  await expect(page.getByLabel('Mô tả', { exact: true })).toHaveAttribute('placeholder', 'Ví dụ: chữ VET GROUP in phẳng màu trắng, đúng như ảnh gốc');

  const [width, height] = [240, 160];
  const photo = await sharp({ create: { width, height, channels: 3, background: '#c8102e' } }).png().toBuffer();
  await page.getByLabel('Ảnh cần sửa bằng cọ', { exact: true }).setInputFiles({ name: 'tee.png', mimeType: 'image/png', buffer: photo });
  await expect(photoSlot(page).getByRole('img', { name: 'tee.png' })).toBeVisible();
  await expect(reason(page)).toHaveText('Tô vùng cần sửa trên ảnh.');

  // The painter: a heading, real buttons, the brush sizes; "Xong" waits for a stroke, and a stroke can be undone.
  const open = maskSlot(page).getByRole('button', { name: 'Tô vùng cần sửa' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Tô vùng cần sửa' });
  await expect(dialog.getByRole('heading', { name: 'Tô vùng cần sửa' })).toBeVisible();
  await expect(dialog.getByRole('radiogroup', { name: 'Cỡ cọ' }).getByRole('radio')).toHaveCount(3);
  await expect(dialog.getByRole('button', { name: 'Xong' })).toBeDisabled();
  const canvas = dialog.getByRole('img', { name: 'Ảnh cần sửa, tô lên vùng cần sửa' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const;
  await page.mouse.move(...at(0.3, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.5), { steps: 5 });
  await page.mouse.move(...at(0.7, 0.5), { steps: 5 });
  await page.mouse.up();
  await expect(dialog.getByRole('button', { name: 'Xoá nét cuối' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Xoá nét cuối' }).click();
  await expect(dialog.getByRole('button', { name: 'Xong' })).toBeDisabled();
  await page.mouse.move(...at(0.3, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.5), { steps: 10 });
  await page.mouse.up();
  await dialog.getByRole('button', { name: 'Xong' }).click();
  await expect(dialog).toBeHidden();

  // The mask is in the second slot, and Run now waits for the words.
  await expect(maskSlot(page).getByRole('img', { name: 'Vùng đã tô, màu trắng' })).toBeVisible();
  await expect(reason(page)).toHaveText('Nhập điều cần vẽ ở vùng đã tô.');
  await expect(runButton(page)).toBeDisabled();
  const words = 'chữ VET GROUP in phẳng màu trắng';
  await page.getByLabel('Mô tả', { exact: true }).fill(words);
  await expect(reason(page)).toHaveCount(0);
  await expect(runButton(page)).toBeEnabled();
  await expect(runButton(page)).toContainText('$0.04');

  // The right design is optional (Run was already on) and goes third; the price stays.
  await expect(page.getByRole('group', { name: 'Ảnh mẫu đúng (tuỳ chọn)', exact: true })).toBeVisible();
  const design = await sharp({ create: { width: 120, height: 60, channels: 3, background: '#1d4ed8' } }).png().toBuffer();
  await page.getByLabel('Ảnh mẫu đúng', { exact: true }).setInputFiles({ name: 'design.png', mimeType: 'image/png', buffer: design });
  await expect(page.getByRole('group', { name: 'Ảnh mẫu đúng (tuỳ chọn)', exact: true }).getByRole('img', { name: 'design.png' })).toBeVisible();
  await expect(runButton(page)).toContainText('$0.04');

  const sent = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/jobs');
  await runButton(page).click();
  const body = (await sent).postDataJSON() as { feature: string; assetIds: string[]; prompt: string; ratio: string; params: Record<string, string> };
  expect([body.feature, body.assetIds.length, body.prompt, body.ratio, body.params]).toEqual(['area_fix', 3, words, 'auto', { resolution: '1K', brief: words }]);
  const reference = await (await page.request.get(`/api/assets/${body.assetIds[2]}/content`)).body();
  expect((await sharp(reference).metadata()).width).toBe(120);

  // The stored mask is the photo's size and two-tone: white on the stroke, black away from it.
  const mask = await (await page.request.get(`/api/assets/${body.assetIds[1]}/content`)).body();
  const { data, info } = await sharp(mask).greyscale().raw().toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) => data[Math.round(y * (info.height - 1)) * info.width + Math.round(x * (info.width - 1))];
  expect([info.width, info.height, pixel(0.5, 0.5), pixel(0.05, 0.05), pixel(0.5, 0.95)]).toEqual([width, height, 255, 0, 0]);
});

test('area fix: another photo, or none, takes the painted mask away', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'areaa');
  await page.goto('/apps/area-fix');
  const photo = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#2a6f4e' } }).png().toBuffer();
  await page.getByLabel('Ảnh cần sửa bằng cọ', { exact: true }).setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: photo });
  await maskSlot(page).getByRole('button', { name: 'Tô vùng cần sửa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tô vùng cần sửa' });
  const canvas = dialog.getByRole('img', { name: 'Ảnh cần sửa, tô lên vùng cần sửa' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  // A tap paints a dot.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await dialog.getByRole('button', { name: 'Xong' }).click();
  await expect(maskSlot(page).getByRole('img', { name: 'Vùng đã tô, màu trắng' })).toBeVisible();

  await photoSlot(page).getByRole('button', { name: 'Bỏ ảnh first.png' }).click();
  await expect(maskSlot(page).getByRole('img')).toHaveCount(0);
  await expect(maskSlot(page).getByRole('button', { name: 'Thêm ảnh trước, rồi tô lên chỗ cần sửa' })).toBeDisabled();
  await expect(reason(page)).toHaveText('Tải lên ảnh: Ảnh cần sửa.');
});

test('area fix: the eraser takes paint back out of the mask, keys undo and redo, and holding the eye shows the photo', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'areaa');
  await page.goto('/apps/area-fix');
  const photo = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#3b5bdb' } }).png().toBuffer();
  await page.getByLabel('Ảnh cần sửa bằng cọ', { exact: true }).setInputFiles({ name: 'erase.png', mimeType: 'image/png', buffer: photo });
  await maskSlot(page).getByRole('button', { name: 'Tô vùng cần sửa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tô vùng cần sửa' });
  const canvas = dialog.getByRole('img', { name: 'Ảnh cần sửa, tô lên vùng cần sửa' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const at = (x: number, y: number): [number, number] => [box.x + x * box.width, box.y + y * box.height];
  const stroke = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 10 });
    await page.mouse.up();
  };
  const done = dialog.getByRole('button', { name: 'Xong' });

  // Ctrl+Z takes the stroke back and Ctrl+Shift+Z brings it again; the brush outline follows the mouse.
  await stroke(at(0.1, 0.5), at(0.9, 0.5));
  expect((await canvas.boundingBox())!.y).toBe(box.y); // the centred dialog keeps its height, so the photo stays under the hand
  const outline = dialog.locator('[class*="ring"]');
  await expect(outline).toBeVisible();
  // ] picks the next size, and the outline grows where the mouse rests.
  const before = (await outline.boundingBox())!.width;
  await page.keyboard.press(']');
  await expect(dialog.getByRole('radio', { name: 'Lớn' })).toBeChecked();
  expect((await outline.boundingBox())!.width).toBeGreaterThan(before * 2);
  await page.keyboard.press('[');
  // Ctrl + wheel over the photo does the same: down a notch makes the brush smaller, up a notch larger, and the page is not zoomed.
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await expect(dialog.getByRole('radio', { name: 'Nhỏ' })).toBeChecked();
  await page.mouse.wheel(0, -100);
  await expect(dialog.getByRole('radio', { name: 'Vừa' })).toBeChecked();
  // Not in the middle of a stroke, which keeps the width it started with.
  await page.mouse.down();
  await page.mouse.wheel(0, -100);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await expect(dialog.getByRole('radio', { name: 'Vừa' })).toBeChecked();
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBe(1);
  await page.keyboard.press('Control+z');
  await expect(done).toBeDisabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(done).toBeEnabled();

  // Holding the eye hides the highlight; letting go brings it back.
  const eye = dialog.getByRole('button', { name: 'Giữ để xem ảnh gốc' });
  const eyeBox = (await eye.boundingBox())!;
  await page.mouse.move(eyeBox.x + eyeBox.width / 2, eyeBox.y + eyeBox.height / 2);
  await page.mouse.down();
  await expect(canvas).toHaveCSS('opacity', '0');
  await page.mouse.up();
  await expect(canvas).not.toHaveCSS('opacity', '0');

  // E picks the eraser (the radio follows); erasing the left half leaves the right half painted.
  await page.keyboard.press('e');
  await expect(dialog.getByRole('radio', { name: 'Tẩy' })).toBeChecked();
  await stroke(at(0.05, 0.5), at(0.5, 0.5));
  await stroke(at(0.05, 0.45), at(0.5, 0.45));
  await stroke(at(0.05, 0.55), at(0.5, 0.55));
  await done.click();
  const thumb = maskSlot(page).getByRole('img', { name: 'Vùng đã tô, màu trắng' });
  await expect(thumb).toBeVisible();
  const id = (await thumb.getAttribute('src'))!.match(/assets\/([^/?]+)/)![1];
  const mask = await (await page.request.get(`/api/assets/${id}/content`)).body();
  const { data, info } = await sharp(mask).greyscale().raw().toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) => data[Math.round(y * (info.height - 1)) * info.width + Math.round(x * (info.width - 1))];
  expect([info.width, info.height, pixel(0.25, 0.5), pixel(0.75, 0.5), pixel(0.75, 0.1)]).toEqual([200, 200, 0, 255, 0]);
});

test('area fix: the photo zooms with the buttons, keys and two fingers (which drop the stroke the first finger began), a Space drag moves it, and strokes land where they show', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'areaa');
  await page.goto('/apps/area-fix');
  const [width, height] = [240, 160];
  const photo = await sharp({ create: { width, height, channels: 3, background: '#2f9e44' } }).png().toBuffer();
  await page.getByLabel('Ảnh cần sửa bằng cọ', { exact: true }).setInputFiles({ name: 'zoom.png', mimeType: 'image/png', buffer: photo });
  await maskSlot(page).getByRole('button', { name: 'Tô vùng cần sửa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tô vùng cần sửa' });
  const canvas = dialog.getByRole('img', { name: 'Ảnh cần sửa, tô lên vùng cần sửa' });
  await expect(canvas).toBeVisible();
  // The centred dialog can still move as it settles (CI once read the box 22 px above where it came to rest): read it until two reads agree.
  const settledBox = async () => {
    for (let last = await canvas.boundingBox(); ; ) {
      await page.waitForTimeout(150);
      const now = await canvas.boundingBox();
      if (JSON.stringify(now) === JSON.stringify(last)) return now!;
      last = now;
    }
  };
  let box = await settledBox(); // the stage, at zoom 1
  let [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const zoomIn = dialog.getByRole('button', { name: 'Phóng to ảnh' });
  const zoomOut = dialog.getByRole('button', { name: 'Thu nhỏ ảnh' });
  await expect(zoomOut).toBeDisabled();

  // Two fingers: the first one's stroke is dropped, spreading them zooms in, and nothing is painted.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [[cx - 20, cy]]);
  await touch('touchMove', [[cx - 25, cy]]);
  await touch('touchStart', [[cx - 25, cy], [cx + 20, cy]]);
  for (let i = 1; i <= 5; i++) await touch('touchMove', [[cx - 25 - i * 12, cy], [cx + 20 + i * 12, cy]]);
  await touch('touchEnd', []);
  await expect(zoomOut).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Xoá nét cuối' })).toBeDisabled();
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });

  // 0 shows the whole photo again; + twice is 2x, kept on the middle, and the + button goes as far as 4x.
  await page.mouse.move(cx, cy);
  await page.keyboard.press('0');
  await expect(zoomOut).toBeDisabled();
  box = await settledBox(); // again, at zoom 1, right before the clicks that are checked in the mask
  [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const zoomed = dialog.getByRole('group', { name: 'Ảnh đang phóng to, dùng phím mũi tên để xem chỗ khác' });
  await expect(zoomed).toHaveCount(0); // at 1x there is nothing to scroll
  await page.keyboard.press('+');
  await zoomIn.click();
  // Zoomed, the scrolling area is a keyboard stop, so the arrow keys can move the photo.
  await expect(zoomed).toHaveAttribute('tabindex', '0');
  // Space and a drag a quarter of the stage to the left moves the photo by it, even with the + button still focused (Space does not press it again), and paints nothing;
  // a dot then lands an eighth of the photo right of the middle. The same drag back to the right, and a dot lands on the middle.
  const spaceDrag = async (dx: number) => {
    await page.mouse.move(cx, cy);
    await page.keyboard.down(' ');
    await page.mouse.down();
    await page.mouse.move(cx + dx, cy, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up(' ');
  };
  await spaceDrag(-box.width / 4);
  await expect(dialog.getByRole('button', { name: 'Xoá nét cuối' })).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Nhỏ' }).check();
  await page.mouse.click(cx, cy);
  await spaceDrag(box.width / 4);
  await page.mouse.click(cx, cy); // the photo's middle
  await expect(page.evaluate(() => visualViewport?.scale)).resolves.toBe(1);
  await dialog.getByRole('button', { name: 'Xong' }).click();
  await expect(dialog).toBeHidden();

  const words = 'logo nhỏ màu trắng';
  await page.getByLabel('Mô tả', { exact: true }).fill(words);
  const sent = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/jobs');
  await runButton(page).click();
  const body = (await sent).postDataJSON() as { assetIds: string[] };
  const mask = await (await page.request.get(`/api/assets/${body.assetIds[1]}/content`)).body();
  const { data, info } = await sharp(mask).greyscale().raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => data[y * info.width + x];
  // Dots at the photo's x 120 and 150 (on its middle row), nothing between them or past the second.
  expect([info.width, info.height, px(120, 80), px(150, 80), px(135, 80), px(170, 80), px(120, 100)]).toEqual([width, height, 255, 255, 0, 0, 0]);
});

test('area fix: erasing every painted stroke leaves Done with a message instead of an empty mask', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'areaa');
  await page.goto('/apps/area-fix');
  const photo = await sharp({ create: { width: 120, height: 120, channels: 3, background: '#868e96' } }).png().toBuffer();
  await page.getByLabel('Ảnh cần sửa bằng cọ', { exact: true }).setInputFiles({ name: 'blank.png', mimeType: 'image/png', buffer: photo });
  await maskSlot(page).getByRole('button', { name: 'Tô vùng cần sửa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tô vùng cần sửa' });
  const canvas = dialog.getByRole('img', { name: 'Ảnh cần sửa, tô lên vùng cần sửa' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // a small dot
  await dialog.getByRole('radio', { name: 'Tẩy' }).check();
  await dialog.getByRole('radio', { name: 'Lớn' }).check();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // a large eraser dot over it
  await dialog.getByRole('button', { name: 'Xong' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Vùng tô đã bị tẩy hết. Hãy tô lại chỗ cần sửa.');
  await expect(maskSlot(page).getByRole('img')).toHaveCount(0);
});
