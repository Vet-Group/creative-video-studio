import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-24T12:00:00+07:00',
  kind: 'improved',
  title: 'Cập nhật giá theo fal.ai: Seedance 2.0 và Sửa video rẻ hơn',
  details: [
    'Giá mỗi giây ở 720p: Seedance 2.0 Reference từ $0.37 xuống $0.3024, Sửa video từ $0.14 xuống $0.126.',
    'Hai mô hình ảnh trước đây báo giá thiếu nay báo đúng: Seedream 5.5 ở 2K là $0.0645 khi có một ảnh đầu vào, và Seedream 5 Pro trên fal.ai cộng $0.0045 cho mỗi ảnh đầu vào từ ảnh thứ hai.',
  ],
  prs: [848],
  audience: 'all',
} satisfies ChangeEntry;
