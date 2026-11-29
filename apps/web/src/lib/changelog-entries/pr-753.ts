import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-29T21:45:00+07:00',
  kind: 'new',
  title: 'Kết nối AI chỉ cho xem',
  details: [
    'Khi tạo khoá hoặc bấm Cho phép một ứng dụng, chọn "Chỉ cho xem, không tạo hay sửa gì" để AI chỉ xem được hạn mức, lịch sử, kết quả và thư viện.',
    'Kết nối chỉ xem bị chặn mọi việc tạo, sửa, xoá hay tốn tiền, và mục Hoạt động gần đây ghi lại từng lần bị chặn.',
  ],
  prs: [753],
  audience: 'all',
} satisfies ChangeEntry;
