import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-06T12:40:00+07:00',
  kind: 'improved',
  title: 'Kết nối AI đồng bộ thư viện và job nhanh hơn',
  details: [
    'Claude Code hay script dùng khoá truy cập giờ chỉ cần hỏi những job và kết quả mới hoặc vừa xong kể từ lần đồng bộ trước, thay vì đọc lại mọi trang mỗi lần.',
    'Khi gửi cùng một ảnh hai lần cho một job, thông báo lỗi nêu rõ ảnh nào bị lặp.',
  ],
  prs: [829],
  audience: 'admin',
} satisfies ChangeEntry;
