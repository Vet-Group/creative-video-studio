import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T09:55:00+07:00',
  kind: 'improved',
  title: 'Bộ mẫu theo mùa nằm ngay dưới chữ Mô tả',
  details: [
    'Các nút Tất cả, Giáng sinh, Năm mới, Bộ khác nay nằm ngay dưới chữ Mô tả của trang tạo ảnh, không còn nằm trong ô viết và vẫn hiện trong lúc bạn gõ.',
    'Khi đã viết mô tả và bấm ra chỗ khác, hàng này thu gọn cùng ô viết để thanh tạo ảnh không che ảnh; bấm lại vào ô là hàng hiện ra.',
  ],
  href: '/image-generation',
  prs: [801],
  audience: 'all',
} satisfies ChangeEntry;
