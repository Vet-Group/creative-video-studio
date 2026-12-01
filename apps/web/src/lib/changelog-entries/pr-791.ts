import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T01:00:00+07:00',
  kind: 'improved',
  title: 'Làm lại nằm cạnh lý do khi kiểm sản phẩm báo lỗi, ghi chú không còn che ảnh',
  details: [
    'Trong chi tiết một mục ở Thư viện, nút Làm lại nằm ngay dưới lý do kiểm sản phẩm, giống thẻ trong Lịch sử, không còn nằm lẫn với nút Dùng lại.',
    'Khi xem ảnh toàn màn hình, ghi chú kiểm sản phẩm nằm dưới ảnh thay vì đè lên ảnh, và trình đọc màn hình đọc được ghi chú đó.',
    'Hộp chọn ứng dụng xoá chữ đã tìm mỗi khi mở lại.',
  ],
  prs: [791],
  audience: 'all',
} satisfies ChangeEntry;
