import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-24T16:15:00+07:00',
  kind: 'ops',
  title: 'Sửa giá GPT Image 2.5: từ $0.21 xuống $0.065 mỗi ảnh',
  details: [
    'Giá cũ là giá của mức chất lượng cao nhất, còn ứng dụng chỉ gửi mức "high". Giá mới gồm một ảnh tham chiếu; mỗi ảnh tham chiếu thêm cộng $0.012.',
    'Công việc gửi qua API có chọn mức chất lượng được tính đúng giá của mức đó. Hai mô hình này vẫn đang tắt.',
  ],
  prs: [851],
  audience: 'admin',
} satisfies ChangeEntry;
