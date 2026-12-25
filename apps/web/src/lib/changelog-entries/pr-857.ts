import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-25T10:20:00+07:00',
  kind: 'fixed',
  title: 'Giá đúng khi có cả tệp âm thanh và khung hình cuối',
  details: [
    'Với Seedance 2.0 và 2.5, khi biểu mẫu Tạo video có tệp âm thanh và còn giữ khung hình cuối, giá hiện ra nay đúng bằng số tiền được giữ khi chạy.',
    'Nếu mô hình không nhận khung hình cuối cùng tệp âm thanh, trang nói rõ ảnh khung cuối sẽ không được gửi. Mô hình nào nhận khung hình cuối khi không có âm thanh thì chỉ cần bỏ tệp âm thanh.',
  ],
  prs: [857],
  audience: 'all',
} satisfies ChangeEntry;
