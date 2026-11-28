import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T21:08:52+07:00',
  kind: 'improved',
  title: 'Đổi màu sản phẩm: lấy màu từ một ảnh tham chiếu',
  details: [
    'Cạnh ô "Màu riêng" có nút "Lấy màu từ ảnh": chọn một ảnh, trang hiện tối đa 5 màu chính của ảnh kèm mã màu, bấm một màu để điền vào ô rồi bấm Thêm màu.',
    'Ảnh chỉ được đọc ngay trong trình duyệt, không tải lên máy chủ; màu thêm vào vẫn tính tối đa 15 màu mỗi lần chạy.',
  ],
  prs: [736],
  audience: 'all',
  href: '/apps/product-recolor',
} satisfies ChangeEntry;
