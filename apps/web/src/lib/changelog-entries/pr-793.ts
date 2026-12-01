import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T01:10:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản gọn hơn: nút bấm dễ chạm, Lịch sử mở nhanh, video liền mạch mở lại từ kịch bản',
  details: [
    'Trên điện thoại và iPad, nút Xem thêm và Viết lại đủ lớn để bấm; khung video đã ghép giữ đúng tỉ lệ nên trang không giật khi video tải xong.',
    'Dòng giá không còn ghi "dùng 12/100000 lượt" cho tài khoản Admin. Tab Ví dụ hiện ngay từ đầu, lỗi khi xoá hiện ngay dưới kịch bản bị lỗi, và mở một kịch bản trong Lịch sử không tải lại cả danh sách.',
    'Trong Lịch sử chung, video liền mạch không còn nút Thử lại hay Chạy lại (làm lại từ kịch bản mới đúng giá và lượt clip); thay vào đó có nút Mở kịch bản.',
  ],
  href: '/apps/storyboard-video',
  prs: [793],
  audience: 'all',
} satisfies ChangeEntry;
