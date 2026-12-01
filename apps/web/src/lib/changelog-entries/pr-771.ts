import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T08:20:00+07:00',
  kind: 'improved',
  title: 'Đổi ứng dụng bằng bảng thẻ có ảnh',
  details: [
    'Nút "Đổi" trên đầu trang ứng dụng nay mở bảng chọn: mỗi ứng dụng là một thẻ có ảnh và mô tả ngắn, chia theo nhóm như trang Ứng dụng, có ô tìm kiếm và dấu "Đang dùng" ở ứng dụng hiện tại.',
    'Sửa lỗi danh sách ứng dụng bị trong suốt và chữ chồng lên form ở trang Sửa video.',
  ],
  href: '/apps',
  prs: [771],
  audience: 'all',
} satisfies ChangeEntry;
