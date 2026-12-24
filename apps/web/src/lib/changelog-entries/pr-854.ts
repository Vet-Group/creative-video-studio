import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-25T04:25:00+07:00',
  kind: 'fixed',
  title: 'Tạo video: nút chạy chờ giá đúng với lựa chọn hiện tại',
  details: ['Khi đổi số ảnh, thời lượng hoặc tỉ lệ, nút Tạo video chờ giá mới rồi mới bấm được, nên không còn chạy theo giá cũ. Nếu không tải được danh sách mô hình, trang báo lỗi kèm nút Thử lại.'],
  prs: [854],
  audience: 'all',
} satisfies ChangeEntry;
