import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T21:05:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản tự kiểm sản phẩm trong ảnh từng cảnh',
  details: [
    'Khi ảnh một cảnh xong, hệ thống so sản phẩm trong ảnh với ảnh sản phẩm bạn chọn. Nếu thấy sai màu, thêm hoặc mất hình in, chữ, logo, sai kiểu áo hoặc không thấy sản phẩm, cảnh đó hiện lý do ngắn ngay dưới ảnh để bạn bấm Tạo lại ảnh.',
    'Sản phẩm được mặc, chụp nghiêng, bị che một phần hay nằm một phần ngoài khung không bị tính là lỗi. Khi có cảnh bị báo, nút Làm video vẫn dùng được nhưng sẽ hỏi lại một lần trước khi làm.',
  ],
  href: '/apps/storyboard-video',
  prs: [784],
  audience: 'all',
} satisfies ChangeEntry;
