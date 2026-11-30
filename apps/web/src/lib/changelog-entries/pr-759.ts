import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-30T10:30:00+07:00',
  kind: 'improved',
  title: 'Lời nhắc khi dùng ví dụ rõ hơn',
  details: [
    'Khi bấm "Dùng ví dụ này", lời nhắc giờ ghi "thay bằng ảnh của bạn" thay vì "ảnh sản phẩm", vì ảnh của ví dụ có thể là người mẫu hay hoạ tiết.',
    'Ô hoạ tiết của Ảnh lặp liền mạch không còn link "Từ kệ sản phẩm", vì hoạ tiết không phải ảnh sản phẩm đã lưu.',
  ],
  href: '/apps/seamless-pattern',
  prs: [759],
  audience: 'all',
} satisfies ChangeEntry;
