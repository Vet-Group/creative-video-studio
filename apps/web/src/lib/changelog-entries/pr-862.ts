import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-31T02:05:00+07:00',
  kind: 'improved',
  title: 'Chọn sẵn mô hình hợp hơn khi làm lại cảnh',
  details: [
    'Trong Video theo kịch bản, khi cảnh bị từ chối vì ảnh có người, mô hình chọn sẵn để làm lại không còn là mô hình vừa từ chối, và nét ít nhất bằng clip cũ nếu có, để cảnh đó không bị mờ hơn các cảnh khác.',
    'Dưới nút làm lại có số lượt clip bạn đã dùng hôm nay.',
  ],
  prs: [862],
  audience: 'all',
} satisfies ChangeEntry;
