import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T04:10:00+07:00',
  kind: 'improved',
  title: 'Trang không còn nhảy xuống khi vừa mở',
  details: [
    'Thẻ giới thiệu tính năng mới giờ nổi ở góc màn hình thay vì chen vào đầu trang, nên nội dung không bị đẩy xuống lúc trang vừa tải xong.',
    'Trang Có gì mới giữ sẵn chỗ cho ảnh minh hoạ, và các nút Ảnh đã tải, Từ kệ sản phẩm có vùng bấm lớn hơn.',
  ],
  prs: [819],
  audience: 'all',
} satisfies ChangeEntry;
