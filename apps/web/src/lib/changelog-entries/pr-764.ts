import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-30T22:30:00+07:00',
  kind: 'new',
  title: 'Tự kiểm sản phẩm trên ảnh kết quả',
  details: [
    'Sau khi ảnh xong, AI so ảnh kết quả với ảnh sản phẩm của bạn. Nếu sản phẩm có vẻ bị đổi màu, đổi hình in hay biến dạng, thẻ kết quả, Lịch sử, Thư viện và chế độ xem toàn màn hình sẽ ghi rõ lý do.',
    'Bấm "Làm lại" ngay dưới lý do để chạy lại với cùng cài đặt. Không có cảnh báo nghĩa là AI không thấy sản phẩm bị đổi; bạn vẫn nên xem lại trước khi dùng.',
    'Đang bật cho Bộ ảnh listing, Đổi màu sản phẩm và Ảnh nhiều góc; các ứng dụng ảnh khác sẽ bật sau khi đủ dữ liệu kiểm.',
  ],
  href: '/apps/listing-set',
  prs: [764],
  audience: 'all',
} satisfies ChangeEntry;
