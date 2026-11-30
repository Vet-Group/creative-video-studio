import { expect, type Page, test } from '@playwright/test';
import { basePrompt } from '../src/lib/prompt-limit';
import { expectOptions, png, select, selectValue, signIn } from './support.test';

// The seamless pattern on the mock model of e2e/serve.ts: Run waits for a motif photo or a description, either alone is enough, and each Run asks for a 1:1 tile that succeeds,
// at 1K unless the member picks 2K.
// A mock job is one call (worker.ts); the seamless calls and the tile are covered by apps/worker/src/seamless.test.ts and worker.test.ts.
const runButton = (page: Page) => page.getByRole('button', { name: /^Chạy(?! lại)/ }); // not a History card's rerun button
const reason = (page: Page) => page.locator('.form-message p.help[role="status"]'); // not the sent-Run notice (FormNotice), which stays beside it after the first Run
const motifSlot = (page: Page) => page.getByRole('group', { name: 'Hoạ tiết (tuỳ chọn)', exact: true });
const waiting = 'Tải lên ảnh hoạ tiết hoặc nhập mô tả hoạ tiết.';
type Job = { id: string; feature: string; status: string };
type Body = { feature: string; assetIds: string[]; prompt?: string; ratio: string; params: Record<string, string> };
const mine = async (page: Page) => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs: Job[] }).jobs.filter((j) => j.feature === 'seamless_pattern');
const succeeded = (page: Page, count: number) => expect.poll(async () => (await mine(page)).filter((j) => j.status === 'succeeded').length, { timeout: 90_000 }).toBe(count);
const posted = (page: Page) => page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/jobs');

test('seamless pattern: Run waits for a motif photo or a description, and a Run from either sends a 1:1 tile request at the picked resolution and succeeds', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'seamlessa');
  await page.goto('/apps');
  await page.getByRole('list', { name: 'Danh sách ứng dụng' }).getByRole('link').filter({ hasText: 'Ảnh lặp liền mạch' }).click();
  await expect(page).toHaveURL(/\/apps\/seamless-pattern$/);

  // Nothing yet: an Examples tab an Admin may put results on, the one optional slot and the description box, and Run waits for one of them.
  await expect(page.getByRole('tab')).toHaveText(['Lịch sử', 'Ví dụ', 'Giới thiệu']);
  await expect(motifSlot(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Từ kệ sản phẩm cho Hoạ tiết (tuỳ chọn)', exact: true })).toHaveCount(0); // a motif is not a saved product
  await expect(reason(page)).toHaveText(waiting);
  await expect(runButton(page)).toBeDisabled();
  await expectOptions(page, 'Độ phân giải', ['1K', '2K']);
  await expect(select(page, 'Độ phân giải')).toHaveAttribute('data-value', '1K');

  // A description alone, at 1K.
  const box = page.getByLabel('Mô tả (tuỳ chọn)');
  await expect(box).toHaveAttribute('placeholder', 'Ví dụ: hoa cúc vàng nhỏ trên nền xanh navy');
  const words = 'hoa cúc vàng nhỏ trên nền xanh navy';
  await box.fill(words);
  await expect(reason(page)).toHaveCount(0);
  await expect(runButton(page)).toBeEnabled();
  const sent = posted(page);
  await runButton(page).click();
  const body = (await sent).postDataJSON() as Body;
  expect([body.feature, body.assetIds, body.prompt, body.ratio, body.params]).toEqual(['seamless_pattern', [], words, '1:1', { resolution: '1K', brief: words }]);
  await succeeded(page, 1);
  const [job] = await mine(page);
  expect(((await (await page.request.get(`/api/jobs/${job!.id}`)).json()) as { prompt: string }).prompt).toBe(basePrompt('seamless_pattern', words));

  // A motif photo alone, at 2K.
  await selectValue(page, 'Độ phân giải', '2K');
  await expect(select(page, 'Độ phân giải')).toHaveAttribute('data-value', '2K');
  await box.fill('');
  await expect(reason(page)).toHaveText(waiting);
  await page.getByLabel('Ảnh hoạ tiết', { exact: true }).setInputFiles({ name: 'motif.png', mimeType: 'image/png', buffer: png() });
  await expect(motifSlot(page).getByRole('img', { name: 'motif.png' })).toBeVisible();
  await expect(reason(page)).toHaveCount(0);
  const again = posted(page);
  await runButton(page).click();
  const photo = (await again).postDataJSON() as Body;
  expect([photo.feature, photo.assetIds.length, photo.prompt, photo.ratio, photo.params]).toEqual(['seamless_pattern', 1, undefined, '1:1', { resolution: '2K' }]);
  await succeeded(page, 2);
});
