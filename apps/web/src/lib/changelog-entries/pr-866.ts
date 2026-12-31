import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-31T16:40:00+07:00',
  kind: 'fixed',
  title: 'Tự chạy lại khi máy chủ của mô hình gặp sự cố',
  details: [
    'Khi máy chủ của mô hình trên fal báo lỗi giữa chừng, ứng dụng tự gửi lại lượt vừa tạo và không tính tiền lần lỗi. Trước đây bạn phải chờ 7 đến 20 phút mới thấy báo lỗi.',
    'Nếu sự cố kéo dài, bạn được báo ngay để thử lại sau hoặc chọn mô hình khác.',
  ],
  prs: [866],
  audience: 'all',
} satisfies ChangeEntry;
