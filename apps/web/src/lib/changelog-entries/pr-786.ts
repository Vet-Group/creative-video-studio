import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T22:15:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản ghi số tiền đã tốn của từng cảnh và tải được ảnh ghép các cảnh',
  details: [
    'Mỗi cảnh ghi số tiền đã tốn đến lúc này, gồm cả ảnh tạo lại và clip thử lại. Đầu kịch bản ghi tổng đã tốn, gồm ảnh, clip và phần AI viết kịch bản.',
    'Nút Tải ảnh ghép các cảnh tải về một ảnh JPEG gồm ảnh mọi cảnh theo thứ tự, có số cảnh dưới mỗi ảnh, tiện gửi duyệt trước khi làm video.',
    'Trên điện thoại, thanh dưới cùng hiện bước cần làm tiếp theo kèm giá (Tạo ảnh các cảnh hoặc Làm video); nút Kịch bản mới chuyển lên cạnh trạng thái kịch bản. Trên màn hình rộng, phần sửa cảnh rộng hơn và ô mô tả hiện đủ chữ. Tab Lịch sử hiện ảnh cảnh 1 thay cho trình phát video.',
  ],
  href: '/apps/storyboard-video',
  prs: [786],
  audience: 'all',
} satisfies ChangeEntry;
