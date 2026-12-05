import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T11:20:00+07:00',
  kind: 'improved',
  title: 'Chỗ chuyển cảnh của video kịch bản êm hơn',
  details: [
    'Ở chỗ video chuyển thẳng sang cảnh sau, tiếng được làm nhỏ dần rồi to lại trong tích tắc, nên không còn nghe tiếng tạch.',
    'Clip làm lại bằng một mô hình không bắt đầu đúng ảnh của cảnh thì vẫn mờ chuyển 0,3 giây thay vì giật cảnh.',
    'Với mockup in từ file thiết kế, phần prompt gửi cho mô hình hiện đúng câu mô tả cảnh đã gửi.',
  ],
  href: '/apps/storyboard-video',
  prs: [825],
  audience: 'all',
} satisfies ChangeEntry;
