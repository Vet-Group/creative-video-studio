import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ImageViewer } from './ImageViewer';

test('the product check note is a polite status line, and no note leaves none', () => {
  const view = (note: string | null) => renderToStaticMarkup(<ImageViewer src="/a.jpg" alt="Ảnh" note={note} onClose={() => undefined} />);
  expect(view('Sản phẩm có thể đã bị đổi · Sai màu')).toContain('<p class="image-viewer-note image-viewer-qc" role="status">Sản phẩm có thể đã bị đổi · Sai màu</p>');
  expect(view(null)).not.toContain('image-viewer-note');
});
