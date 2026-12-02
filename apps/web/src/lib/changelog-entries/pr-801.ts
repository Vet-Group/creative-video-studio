import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T09:55:00+07:00',
  kind: 'improved',
  title: 'Bộ mẫu theo mùa luôn hiện dưới ô Mô tả',
  details: [
    'Các nút Tất cả, Giáng sinh, Năm mới, Bộ khác nay nằm ngay dưới chữ Mô tả của trang tạo ảnh, không còn nằm trong ô viết và không biến mất khi bạn bắt đầu gõ.',
    'Đổi bộ mẫu bất cứ lúc nào để lọc lại các gợi ý nhanh trong ô.',
  ],
  href: '/image-generation',
  prs: [801],
  audience: 'all',
} satisfies ChangeEntry;
