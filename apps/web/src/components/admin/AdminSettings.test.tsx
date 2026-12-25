import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { SettingsForm } from './AdminSettings';

const model = (id: string, over: { enabled?: boolean; priced?: boolean; retired?: boolean } = {}) => ({ id, label: id, provider: 'fal', enabled: false, priced: true, retired: false, ...over });
const settings = {
  monthlyCapUsd: '200', memberDailyClipCap: 10, memberDailyAnalysisCap: 5, featuresMonthlyCapUsd: '100', memberDailyUsdCap: '5', memberMonthlyUsdCap: '50', featureCaps: [],
  models: [model('kling'), model('draft', { priced: false }), model('gone', { retired: true }), model('gone-but-on', { retired: true, enabled: true })],
  vertexActiveProject: null, vertexAccounts: [], balanceWarningUsd: '10',
};

test('a model its provider retired cannot be switched on and says why; one that is still on can be switched off', () => {
  const html = renderToStaticMarkup(<SettingsForm settings={settings} reload={() => undefined} />);
  const row = (id: string) => html.split('<label class="model">').find((r) => r.includes(`</span>${id}<`) || r.includes(`<span>${id}<`))!;
  const off = (id: string) => row(id).includes('disabled=""');
  expect(['kling', 'draft', 'gone', 'gone-but-on'].map(off)).toEqual([false, true, true, false]);
  expect(['kling', 'draft', 'gone', 'gone-but-on'].map((id) => row(id).includes('Nhà cung cấp đã ngừng'))).toEqual([false, false, true, true]);
  expect(row('draft')).toContain('Chưa có giá');
});
