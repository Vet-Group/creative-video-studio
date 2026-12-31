import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-31T17:20:00+07:00',
  kind: 'improved',
  title: 'Trợ lý AI xem được danh sách mẫu có sẵn',
  details: [
    'Trợ lý AI đã kết nối qua MCP có thể liệt kê các mẫu chuyển động và phong cách ảnh để chọn thay cho mô tả tự viết.',
    'Khi một lượt tạo bị lỗi, trợ lý nhận được lý do rõ ràng, ví dụ ảnh có người thật, để biết nên đổi ảnh hay đổi mô hình.',
  ],
  prs: [868],
  audience: 'all',
} satisfies ChangeEntry;
