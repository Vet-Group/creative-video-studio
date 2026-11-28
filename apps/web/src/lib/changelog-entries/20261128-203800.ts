import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T20:38:00+07:00',
  kind: 'improved',
  title: 'Chuyển trang và tab mượt hơn, ảnh phóng to từ thẻ, nút tạm dừng video xem trước',
  details: [
    'Chuyển giữa các trang và giữa các tab Lịch sử, Ví dụ, Giới thiệu giờ mờ chuyển nhẹ; thanh bên và thanh trên đứng yên. Ảnh hoặc clip trong trình xem phóng to ra từ chính thẻ vừa bấm và thu về thẻ đó khi đóng.',
    'Menu tài khoản có thêm mục Tạm dừng video xem trước (và Phát video xem trước): một nút cho mọi video lặp trên thẻ, nhớ theo từng thiết bị. Khi máy bật giảm chuyển động, các video lặp không tự chạy mà dừng ở ảnh bìa cho đến khi bạn bấm Phát.',
    'Các khung chờ tải danh sách dùng chung một kiểu, và đứng yên khi bật giảm chuyển động.',
  ],
  prs: [733],
  audience: 'all',
} satisfies ChangeEntry;
