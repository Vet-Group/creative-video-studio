import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { QC_FLAG_TITLE } from '@/lib/qc';
import { QcFlag } from './QcFlag';

test('pending and flagged render one polite status element of the same type, so the change from one to the other is announced', () => {
  const pending = renderToStaticMarkup(<QcFlag qc={{ status: 'pending', reasons: [] }} />);
  const flagged = renderToStaticMarkup(
    <QcFlag qc={{ status: 'flagged', reasons: ['Sai màu'] }}>
      <button type="button">Làm lại</button>
    </QcFlag>,
  );
  expect(pending).toBe('<div role="status" class="muted qc-pending">Đang kiểm sản phẩm…</div>');
  expect(flagged).toMatch(/^<div role="status" class="warn qc-flag">/);
  expect(flagged).toContain(QC_FLAG_TITLE);
  expect(flagged).toContain('<li>Sai màu</li>');
  expect(flagged).toContain('Làm lại');
  for (const status of ['ok', 'error'] as const) expect(renderToStaticMarkup(<QcFlag qc={{ status, reasons: [] }} />)).toBe('');
  expect(renderToStaticMarkup(<QcFlag qc={null} />)).toBe('');
});
