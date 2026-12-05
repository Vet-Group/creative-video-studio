import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T08:30:00+07:00',
  kind: 'improved',
  title: 'Trang Tạo ảnh đứng yên khi vừa mở',
  details: [
    'Phông chữ tải cùng trang, nên chữ trên các nút không còn đổi bề rộng và xô lệch hàng nút lúc trang vừa hiện.',
    'Nút Tuỳ chọn khác nằm cạnh nút Tạo ảnh ở góc phải, nên không còn bị đẩy sang khi các lựa chọn tỉ lệ, độ phân giải hiện ra.',
  ],
  href: '/image-generation',
  prs: [822],
  audience: 'all',
} satisfies ChangeEntry;
