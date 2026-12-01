import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T19:30:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản giữ cùng người và bối cảnh giữa các cảnh',
  details: [
    'Khi bấm tạo ảnh các cảnh, ảnh cảnh 1 được tạo trước. Khi ảnh này xong, các cảnh còn lại tự được tạo và lấy ảnh cảnh 1 làm mẫu, nên người, trang phục và bối cảnh giống nhau hơn giữa các cảnh.',
    'AI viết kịch bản kèm một dòng mô tả chung về người xuất hiện và bối cảnh, dùng cho ảnh của mọi cảnh; dòng này hiện trong phần Prompt tiếng Anh của mỗi cảnh. Chuyển động trong mỗi clip bắt đầu và dừng nhẹ nhàng để chỗ nối giữa các clip mượt hơn.',
    'Nếu ảnh cảnh 1 bị lỗi hoặc đã bị xoá, hãy tạo lại ảnh cảnh 1 trước khi tạo ảnh các cảnh khác. Tạo lại ảnh cảnh 1 không tự tạo lại các cảnh khác. Giá ảnh các cảnh sau cao hơn một chút vì có thêm ảnh mẫu; giá đúng hiện trên nút.',
  ],
  href: '/apps/storyboard-video',
  prs: [779],
  audience: 'all',
} satisfies ChangeEntry;
