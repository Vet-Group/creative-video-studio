import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T17:05:00+07:00',
  kind: 'improved',
  title: 'Video quay chậm hoặc trên 60 khung hình/giây được tự chuyển, không còn bị từ chối',
  details: [
    'Sửa video giờ nhận cả video trên 60 khung hình/giây (ví dụ quay chậm): hệ thống tự chuyển về 30 khung hình/giây trước khi gửi, giữ nguyên độ dài, kích thước và âm thanh, giá không đổi.',
    'Video gửi cho Motion Control, video tham chiếu của Marketing Studio và Smart Remake cũng được chuyển như vậy.',
  ],
  href: '/apps/video-edit',
  prs: [809],
  audience: 'all',
} satisfies ChangeEntry;
