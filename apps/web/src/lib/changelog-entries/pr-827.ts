import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T16:50:00+07:00',
  kind: 'improved',
  title: 'Kết nối AI dùng được app video kịch bản',
  details: [
    'Claude Code hay script dùng khoá truy cập giờ tạo được kịch bản, ảnh từng cảnh, video, clip làm lại và video liền mạch, như khi bạn bấm trên web.',
    'Mỗi bước tốn tiền chỉ xác nhận một lần cho tổng giá của cả bước, ví dụ làm video 4 cảnh là một lần xác nhận cho cả 4 clip. Nếu giá mô hình tăng giữa chừng, clip đó bị từ chối chứ không tính giá cao hơn.',
    'Lần gọi đầu chỉ báo giá và không đổi gì trên kịch bản; khoá chỉ đọc vẫn không tạo hay sửa được kịch bản.',
  ],
  href: '/apps/storyboard-video',
  prs: [827],
  audience: 'all',
} satisfies ChangeEntry;
