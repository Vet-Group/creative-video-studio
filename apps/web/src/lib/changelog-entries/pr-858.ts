import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-25T14:32:00+07:00',
  kind: 'fixed',
  title: 'Bảng chọn mô hình luôn đóng khi đổi chiều rộng cửa sổ',
  details: ['Trước đây, nếu xoay máy hoặc kéo cửa sổ đúng lúc trang đang cuộn, bảng có thể vẫn mở và mất từ khoá đang tìm. Nay bảng đóng lại, và mở lại trong 30 giây thì từ khoá vẫn còn.'],
  prs: [858],
  audience: 'all',
} satisfies ChangeEntry;
