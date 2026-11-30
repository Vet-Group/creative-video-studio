import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T01:30:00+07:00',
  kind: 'new',
  title: 'Video theo kịch bản',
  details: [
    'Ứng dụng mới: viết vài dòng ý tưởng và chọn ảnh sản phẩm, AI chia thành 3–5 cảnh khoảng 5 giây. Bạn sửa kịch bản và xem ảnh từng cảnh trước khi làm video.',
    'Bấm "Làm video" để xem tổng giá và số lượt clip còn trong ngày; mỗi cảnh thành một clip rồi được ghép tự động thành một video, giữ âm thanh khi mô hình có tạo tiếng.',
  ],
  href: '/apps/storyboard-video',
  prs: [767],
  audience: 'all',
} satisfies ChangeEntry;
