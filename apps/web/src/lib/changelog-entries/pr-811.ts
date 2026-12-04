import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T21:00:00+07:00',
  kind: 'fixed',
  title: 'Khi một lượt tạo bị từ chối, trang nói rõ lý do thay cho câu "hãy thử lại"',
  details: [
    'Ở mọi công cụ và ứng dụng: video quá dài, quá nặng, sai tỉ lệ hay sai số khung hình, mô hình chưa bật, ảnh đã bị xoá hoặc mô tả quá dài đều được báo đúng lý do và cách sửa.',
  ],
  prs: [811],
  audience: 'all',
} satisfies ChangeEntry;
