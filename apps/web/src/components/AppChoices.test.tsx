import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { toAppConfig } from '@/lib/custom-apps';
import { AppChoices, AppPickerBody, CustomAppsProvider } from './AppPage';
import { Modal } from './Modal';

vi.mock('@/lib/use-samples', async (orig) => ({ ...(await orig<typeof import('@/lib/use-samples')>()), useSamples: () => new Set(['app-face-swap.jpg', 'app-face-swap.mp4']), samplesPending: () => false }));

const row = { id: '0b5e1c7a-5c41-4c0e-9d6e-3c3f1a2b4d5e', feature: 'video', name: 'Video xoay sản phẩm', description: 'Xoay sản phẩm 360 độ', category: 'video', aspect: '9:16', durationS: 5, params: {}, inputs: [{ slot: { label: 'Ảnh 1', hint: '' } }], publishedAt: new Date('2026-11-27T00:00:00Z'), outputAssetId: 'out-1', posterAssetId: 'poster-1' };
const headings = (html: string) => [...html.matchAll(/<h3 [^>]*>([^<]+)<\/h3>/g)].map((m) => m[1]);
const hrefs = (html: string) => [...html.matchAll(/href="\/apps\/([^"]+)"/g)].map((m) => m[1]);

test('the picker groups the apps by category in the Apps index order and marks the current one', () => {
  const html = renderToStaticMarkup(<AppChoices current="face-swap" search="" />);
  expect(headings(html)).toEqual(['Thời trang', 'Chỉnh ảnh', 'Video', 'Tiện ích']);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  const current = html.split('<li>').find((li) => li.includes('href="/apps/face-swap"'))!;
  expect(current).toContain('aria-current="page"');
  expect(current).toContain('Đang dùng');
  expect(html.match(/Đang dùng/g)).toHaveLength(1);
  expect(hrefs(html)).not.toContain('smart-remake'); // off unless both REA flags are on
});

test('a card shows the still thumbnail of its art, never the loop, and an app without art keeps its icon tile', () => {
  const html = renderToStaticMarkup(<AppChoices current="reframe" search="" />);
  const card = (slug: string) => html.split('<li>').find((li) => li.includes(`href="/apps/${slug}"`))!;
  expect(card('face-swap')).toContain('src="/api/samples/app-face-swap.jpg?thumb=1"');
  expect(html).not.toContain('<video');
  expect(card('reframe')).toContain('<svg');
});

test('the search box filters the cards, without diacritics too, and drops the groups it empties', () => {
  const html = renderToStaticMarkup(<AppChoices current="face-swap" search="xoa nen" />);
  expect(hrefs(html)).toEqual(['background-remover']);
  expect(headings(html)).toEqual(['Chỉnh ảnh']);
  const none = renderToStaticMarkup(<AppChoices current="face-swap" search="không có gì cả" />);
  expect(none).toContain('Không có ứng dụng nào khớp.');
  expect(none).not.toContain('<h3');
});

test('the picker search lives in the dialog body, which Modal drops on close, so it is empty at every open', () => {
  const body = renderToStaticMarkup(<AppPickerBody current="face-swap" onPick={() => undefined} />);
  expect(body).toContain('placeholder="Tìm ứng dụng..." value=""');
  expect(headings(body)).toEqual(['Thời trang', 'Chỉnh ảnh', 'Video', 'Tiện ích']);
  const closed = renderToStaticMarkup(
    <Modal open={false} onClose={() => undefined} label="Chọn ứng dụng">
      <AppPickerBody current="face-swap" onPick={() => undefined} />
    </Modal>,
  );
  expect(closed).not.toContain('type="search"');
});

test("the workspace's custom apps join their category after the built-in apps, as on the Apps index", () => {
  const html = renderToStaticMarkup(
    <CustomAppsProvider apps={[toAppConfig(row, ['m'])]}>
      <AppChoices current="face-swap" search="" />
    </CustomAppsProvider>,
  );
  const video = html.slice(html.indexOf('>Video</h3>'), html.indexOf('>Tiện ích</h3>'));
  expect(hrefs(video).at(-1)).toBe(row.id);
  expect(html).toContain('Xoay sản phẩm 360 độ');
});
