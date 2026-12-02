import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T10:30:00+07:00',
  kind: 'new',
  title: 'Trang Hàng đợi cho Admin',
  details: ['Trang Hàng đợi trong khu quản trị cho xem từng hàng đợi của worker đang chờ, đang chạy và đã lưu bao nhiêu job, chỉ để xem.', 'Số liệu do worker cập nhật khoảng mỗi phút; bấm Làm mới để đọc lại.'],
  href: '/admin/queues',
  prs: [799],
  audience: 'admin',
} satisfies ChangeEntry;
