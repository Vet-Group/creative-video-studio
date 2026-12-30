import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-30T23:05:00+07:00',
  kind: 'improved',
  title: 'Đổi mô hình cho cảnh bị từ chối',
  details: [
    'Trong Video theo kịch bản, khi một cảnh làm lỗi hoặc bị từ chối, bạn chọn được mô hình khác để làm lại cảnh đó. Giá hiện ngay trên nút trước khi bạn bấm.',
    'Nếu cảnh bị từ chối vì ảnh có người, trang chọn sẵn một mô hình nhận ảnh có người. Khi nhiều cảnh lỗi, bạn làm lại tất cả bằng một nút.',
  ],
  prs: [861],
  audience: 'all',
} satisfies ChangeEntry;
