import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-29T02:53:00+07:00',
  kind: 'improved',
  title: 'Video hướng dẫn có bản dọc cho điện thoại',
  details: [
    'Trên điện thoại, mỗi video hướng dẫn giờ phát bản dọc 9:16 với chữ rõ hơn, vừa trong một màn hình cùng nút điều khiển. Máy tính bảng và máy tính vẫn xem bản ngang như cũ.',
    'Khung video giữ chỗ từ lúc trang mở, nên nội dung bên dưới không bị đẩy xuống khi video xuất hiện.',
  ],
  prs: [743],
  href: '/tutorials',
  audience: 'all',
} satisfies ChangeEntry;
