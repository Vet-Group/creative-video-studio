import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { appBySlug, HOOK_EFFECTS } from '@/lib/apps';
import { byPacks, packState } from '@/lib/seasons';
import { EffectPicker, HookEffectsApp } from './HookEffectsApp';
import { JobsProvider } from './jobs';

const samples = vi.hoisted(() => ({ have: new Set<string>() }));
vi.mock('@/lib/use-samples', async (orig) => ({ ...(await orig<typeof import('@/lib/use-samples')>()), useSamples: () => samples.have }));
beforeEach(() => {
  samples.have = new Set();
});

const labels = ['Phồng rồi bóp', 'Tan chảy thành sản phẩm', 'Rơi vào khung', 'Hộp bung mở', 'Quả cầu tuyết', 'Hộp quà Giáng sinh', 'Trái tim bay', 'Sương mù Halloween', 'Pháo hoa 4/7', 'Lá thu bay'];
const december = packState(new Date('2026-12-01T12:00:00+07:00'));

test('the picker is a radiogroup of every effect with the chosen one checked, and a tile with no sample shows its label alone', () => {
  const html = renderToStaticMarkup(<EffectPicker effects={HOOK_EFFECTS} value="squish" onChange={() => {}} />);
  expect(html).toContain('role="radiogroup"');
  expect(html.match(/type="radio"/g)).toHaveLength(HOOK_EFFECTS.length);
  for (const label of labels) expect(html).toContain(`>${label}</span>`);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).toMatch(/value="squish"[^>]*checked=""|checked=""[^>]*value="squish"/);
  expect(html).not.toContain('<video');
  expect(html).not.toContain('<img');
});

test('the chosen tile plays its loop and the others show only their still', () => {
  samples.have = new Set(['hook-effect-squish.mp4', 'hook-effect-squish.jpg', 'hook-effect-melt.mp4', 'hook-effect-melt.jpg', 'hook-effect-drop.jpg']);
  const html = renderToStaticMarkup(<EffectPicker effects={HOOK_EFFECTS} value="melt" onChange={() => {}} />);
  expect(html.match(/<video/g)).toHaveLength(1);
  expect(html).toContain('/api/samples/hook-effect-melt.mp4');
  expect(html).not.toContain('hook-effect-squish.mp4');
  expect(html).toContain('/api/samples/hook-effect-squish.jpg');
  expect(html).toContain('/api/samples/hook-effect-drop.jpg');
});

test('in the Christmas season the two Christmas tiles lead the picker, and every other effect follows', () => {
  const html = renderToStaticMarkup(<EffectPicker effects={byPacks(HOOK_EFFECTS, december.active, null)} value="snow-globe" onChange={() => {}} />);
  expect([...html.matchAll(/value="([a-z0-9-]+)"/g)].map((m) => m[1])).toEqual(['snow-globe', 'gift-unwrap', 'squish', 'melt', 'drop', 'box-burst', 'heart-pop', 'spooky-fog', 'fireworks', 'autumn-leaves']);
  for (const label of labels) expect(html).toContain(`>${label}</span>`);
});

test('the form has the product slot, the picker and the three notes, and no prompt, ratio, length, audio or model control', () => {
  const html = renderToStaticMarkup(
    <JobsProvider userId="u1">
      <HookEffectsApp app={appBySlug('hook-effects')!} packs={december} />
    </JobsProvider>,
  );
  expect(html).toContain('Ảnh sản phẩm');
  expect(html.match(/type="radio"/g)).toHaveLength(HOOK_EFFECTS.length);
  expect(html).toMatch(/value="snow-globe"[^>]*checked=""|checked=""[^>]*value="snow-globe"/); // the first in season
  // One chip per pack with an effect, in season first, and no select: "Tất cả" pressed.
  expect([...html.matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)</g)].map((m) => [m[2], m[1]])).toEqual([
    ['Tất cả', 'true'], ['Giáng sinh', 'false'], ['Valentine', 'false'], ['Ngày 4/7', 'false'], ['Halloween', 'false'], ['Lễ Tạ ơn', 'false'], // then by the day each opens next
  ]);
  expect(html).toContain('Ảnh không đúng khung dọc sẽ được thêm viền cùng màu nền, sản phẩm không bị cắt.');
  expect(html).toContain('Chữ nhỏ trên sản phẩm có thể bị nhoè hoặc méo trong lúc hiệu ứng chạy.');
  expect(html).toContain('Clip có sẵn âm thanh do mô hình tự tạo, có thể có tiếng nói; tắt tiếng khi ghép nếu không cần.');
  expect(html).not.toMatch(/<textarea|type="range"|role="combobox"|<select/);
  expect(html).toContain('Đang tải danh sách mô hình...'); // the models load in an effect, which a static render does not run
});
