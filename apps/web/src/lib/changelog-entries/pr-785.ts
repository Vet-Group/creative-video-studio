import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T22:10:00+07:00',
  kind: 'improved',
  title: 'Tạo người mẫu AI: chọn màu da theo 10 tông Monk',
  details: [
    'Mục Màu da có 10 tông theo thang Monk, mỗi tông có ô màu mẫu, thay cho 3 mức Sáng, Trung bình, Sâu. Tên tông đang chọn hiện ngay dưới hàng ô màu.',
    'Lượt tạo và người mẫu đã lưu trước đây vẫn dùng lại được: Sáng thành Tông 2, Trung bình thành Tông 5, Sâu thành Tông 9.',
  ],
  href: '/apps/ai-fashion-model',
  prs: [785, 787],
  audience: 'all',
} satisfies ChangeEntry;
