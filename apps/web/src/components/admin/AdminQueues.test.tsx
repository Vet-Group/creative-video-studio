// The Queues page's table: one read-only row per queue, a paused queue marked, an empty list explained.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { QueueTable } from './AdminQueues';

const row = { name: 'video', queued: 5, ready: 3, deferred: 1, active: 2, failed: 4, total: 9, paused: false };

test('a queue shows its counts in one row, and the page has no action button', () => {
  const html = renderToStaticMarkup(<QueueTable queues={[row]} />);
  expect(html).toContain('<td>video</td><td>5</td><td>3</td><td>1</td><td>2</td><td>4</td><td>9</td>');
  expect(html).not.toContain('<button');
});

test('a paused queue is marked', () => {
  expect(renderToStaticMarkup(<QueueTable queues={[{ ...row, paused: true }]} />)).toContain('(đang tạm dừng)');
});

test('no queue shows the empty note', () => {
  expect(renderToStaticMarkup(<QueueTable queues={[]} />)).toContain('Chưa có hàng đợi nào');
});
