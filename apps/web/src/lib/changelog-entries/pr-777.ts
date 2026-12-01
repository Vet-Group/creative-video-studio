import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T19:00:00+07:00',
  kind: 'improved',
  title: 'Khung prompt dễ lọc hơn, chọn ứng dụng nhanh hơn',
  details: [
    'Ở Tạo video, hộp Khung prompt trên điện thoại xếp các loại hàng thành một hàng vuốt ngang, nên thấy khung ngay. Ô mùa chia nhóm Ngách và Mùa khác; lọc không ra khung nào thì có dòng báo kèm nút Bỏ lọc. Chữ mô tả dưới tên khung cũng rõ hơn.',
    'Bấm "Đổi" ở một ứng dụng, danh sách mở ngay chỗ ứng dụng đang dùng.',
    'Trình đọc màn hình đọc lên khi kết quả bị gắn cờ kiểm sản phẩm.',
  ],
  href: '/create',
  prs: [777],
  audience: 'all',
} satisfies ChangeEntry;
