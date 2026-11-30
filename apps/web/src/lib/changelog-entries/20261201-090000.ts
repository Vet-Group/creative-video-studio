import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T09:00:00+07:00',
  kind: 'new',
  title: 'Bộ mẫu theo mùa và ngách',
  details: [
    'Tạo ảnh có hàng "Bộ mẫu": các dịp sắp tới (Giáng sinh, Năm mới, Valentine, Lễ Tạ ơn…) và ô "Bộ khác" với các ngách Thú cưng, Gia đình & tên riêng, Đức tin, Người Mỹ bản địa. Chọn một bộ để chỉ xem gợi ý của bộ đó; "Tất cả" vẫn có mọi gợi ý, dịp đang tới xếp trước.',
    'Khung prompt của Tạo video có ô "Mùa / ngách", Bộ ảnh listing có thêm cảnh cho từng dịp và ngách (cảnh chưa tới mùa gọn sau nút "+N cảnh khác"), Hiệu ứng mở đầu có thêm Trái tim bay, Sương mù Halloween, Pháo hoa 4/7 và Lá thu bay.',
    'Trang Khám phá có thẻ dịp sắp tới, bấm vào mở Tạo ảnh với bộ mẫu của dịp đó.',
  ],
  href: '/image-generation',
  prs: [761],
  audience: 'all',
} satisfies ChangeEntry;
