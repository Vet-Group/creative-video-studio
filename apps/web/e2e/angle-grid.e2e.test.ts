import { expect, type Page, test } from '@playwright/test';
import { ANGLE_GRIDS, gridPrompt } from '../src/lib/apps';
import { expectOptions, pickModel, png, select, selectValue, signIn } from './support.test';

// The angle grid on the mock and priced models of e2e/serve.ts: one product photo in, one job per Run whose request carries the picked grid, the frame that fits it and the grid's prompt,
// at 1K unless the member picks 2K (never 4K). A mock job is one call that succeeds; the priced model's jobs are never sent.
const runButton = (page: Page) => page.getByRole('button', { name: /^Chạy(?! lại)/ }); // not a History card's rerun button
const reason = (page: Page) => page.locator('.form-message p.help[role="status"]'); // not the sent-Run notice (FormNotice), which stays beside it after the first Run
const grids = (page: Page) => page.getByRole('radiogroup', { name: 'Kiểu lưới' });
const productSlot = (page: Page) => page.getByRole('group', { name: 'Sản phẩm', exact: true });
type Job = { id: string; feature: string; status: string; grid: string | null };
type Body = { feature: string; assetIds: string[]; prompt?: string; ratio: string; params: Record<string, string> };
const mine = async (page: Page) => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs: Job[] }).jobs.filter((j) => j.feature === 'angle_grid');
const posted = (page: Page) => page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/jobs');

test('angle grid: the grid is picked in the page, and each Run sends one job with that grid, its ratio and its prompt, which succeeds and is reused with the same grid', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'anglegrida');
  await page.goto('/apps');
  await page.getByRole('list', { name: 'Danh sách ứng dụng' }).getByRole('link').filter({ hasText: 'Ảnh ghép nhiều góc' }).click();
  await expect(page).toHaveURL(/\/apps\/angle-grid$/);

  // Nothing yet: the product slot, the three grids with the 2x2 one picked, the notes, a resolution of 1K or 2K, and Run waits for the photo.
  await expect(page.getByRole('tab')).toHaveText(['Lịch sử', 'Giới thiệu']);
  await expect(productSlot(page)).toBeVisible();
  await expect(grids(page).getByRole('radio')).toHaveCount(3);
  await expect(grids(page).getByRole('radio', { name: '4 góc (2×2)' })).toBeChecked();
  for (const name of ['6 góc (3×2)', '9 góc (3×3)']) await expect(grids(page).getByRole('radio', { name })).not.toBeChecked();
  await expect(page.getByText('Một lượt tạo một ảnh, tính tiền một ảnh. Mặt sau và hai bên là AI đoán từ ảnh mặt trước. Cần từng góc rõ nét, cỡ lớn? Dùng Ảnh nhiều góc.')).toBeVisible();
  await expect(page.getByText('Lưới 9 góc nên chọn 2K để từng ô rõ hơn.', { exact: true })).toBeVisible(); // exact: the step summary repeats it
  await expect(reason(page)).toHaveText('Tải lên ảnh: Sản phẩm.');
  await expect(runButton(page)).toBeDisabled();
  await page.getByLabel('Ảnh sản phẩm', { exact: true }).setInputFiles({ name: 'hoodie.png', mimeType: 'image/png', buffer: png() });
  await expect(productSlot(page).getByRole('img', { name: 'hoodie.png' })).toBeVisible();
  await expect(reason(page)).toHaveCount(0);

  // One Run at each grid on the mock model: the frame follows the grid, the prompt is the grid's own, and there is no prompt box.
  await pickModel(page, /Mock grid E2E/);
  await expectOptions(page, 'Độ phân giải', ['1K', '2K']);
  await expect(select(page, 'Độ phân giải')).toHaveAttribute('data-value', '1K');
  for (const grid of ANGLE_GRIDS) {
    await grids(page).getByText(grid.label, { exact: true }).click();
    await expect(grids(page).getByRole('radio', { name: grid.label })).toBeChecked();
    await expect(runButton(page)).toBeEnabled();
    const sent = posted(page);
    await runButton(page).click();
    const body = (await sent).postDataJSON() as Body;
    expect([body.feature, body.assetIds.length, body.prompt, body.ratio, body.params]).toEqual(['angle_grid', 1, gridPrompt(grid.id), grid.ratio, { resolution: '1K', grid: grid.id }]);
    await expect(page.getByText('Đã gửi lượt tạo')).toBeVisible();
  }
  await expect.poll(async () => (await mine(page)).map((j) => [j.grid, j.status]).sort(), { timeout: 90_000 }).toEqual([['2x2', 'succeeded'], ['3x2', 'succeeded'], ['3x3', 'succeeded']]);
  for (const grid of ANGLE_GRIDS) await expect(page.getByRole('heading', { name: `Ảnh ghép nhiều góc · ${grid.label}`, level: 3 })).toBeVisible();

  // Reuse the 6-view card: the photo back in its slot and its grid picked again.
  const six = (await mine(page)).find((j) => j.grid === '3x2')!;
  await page.goto(`/apps/angle-grid?reuse=${six.id}`);
  await expect(productSlot(page).getByRole('img', { name: 'hoodie.png' })).toBeVisible();
  await expect(grids(page).getByRole('radio', { name: '6 góc (3×2)' })).toBeChecked();

  // A priced model: the Run button shows the price of one image at the picked resolution, whatever the grid, and 4K is not offered though the row prices it.
  await pickModel(page, /Mock grid priced/);
  await expectOptions(page, 'Độ phân giải', ['1K', '2K']);
  await selectValue(page, 'Độ phân giải', '1K');
  await expect(runButton(page)).toContainText('$0.034');
  await grids(page).getByText('9 góc (3×3)', { exact: true }).click();
  await expect(runButton(page)).toContainText('$0.034');
  await selectValue(page, 'Độ phân giải', '2K');
  await expect(runButton(page)).toContainText('$0.05');
});
