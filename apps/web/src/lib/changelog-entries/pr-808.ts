import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T16:30:00+07:00',
  kind: 'fixed',
  title: 'Sửa video: nói rõ vì sao video bị từ chối',
  details: ['Khi video có số khung hình/giây hoặc kích thước mà mô hình không nhận (ví dụ video 97 khung hình/giây), trang báo đúng lý do và cách xuất lại video, thay cho câu "hãy thử lại" chung chung.'],
  href: '/apps/video-edit',
  prs: [808],
  audience: 'all',
} satisfies ChangeEntry;
