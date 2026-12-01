import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T21:00:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản chuyển cảnh mượt, không còn cắt cụt giữa các clip',
  details: [
    'Các clip của video theo kịch bản giờ được ghép bằng hiệu ứng chồng mờ dài 0,3 giây ở mỗi chỗ nối, cả hình lẫn tiếng, thay cho cú cắt thẳng. Không có tuỳ chọn nào cần chỉnh và bước ghép vẫn miễn phí.',
    'Mỗi chỗ nối chồng lên nhau 0,3 giây nên video ghép ngắn hơn tổng các clip 0,3 giây cho mỗi chỗ nối; ví dụ 3 clip 5 giây ra video 14,4 giây. Giá không đổi vì giá chỉ tính theo từng clip.',
  ],
  href: '/apps/storyboard-video',
  prs: [783],
  audience: 'all',
} satisfies ChangeEntry;
