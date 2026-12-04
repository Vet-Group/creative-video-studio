import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T19:20:00+07:00',
  kind: 'fixed',
  title: 'Video HDR quay chậm từ iPhone không còn bị nhạt màu khi tự chuyển về 30 khung hình/giây',
  details: [
    'Video HDR trên 60 khung hình/giây được chuyển sang màu thường trước khi gửi, nên màu giữ đúng như khi xem trên điện thoại.',
    'Nếu bản đã chuyển vượt 200 MB, lượt tạo báo lỗi ngay và không bị tính tiền.',
  ],
  href: '/apps/video-edit',
  prs: [810],
  audience: 'all',
} satisfies ChangeEntry;
