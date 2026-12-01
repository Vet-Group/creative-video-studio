import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T17:05:00+07:00',
  kind: 'improved',
  title: 'Thêm sản phẩm từ link Shopify',
  details: [
    'Khi thêm sản phẩm ở Thư viện > Sản phẩm, dán link trang sản phẩm trên cửa hàng Shopify rồi bấm "Lấy ảnh": tên, loại và tối đa 4 ảnh được điền sẵn, bạn xem lại rồi bấm Lưu.',
  ],
  href: '/library?kind=products',
  prs: [780, 781],
  audience: 'all',
} satisfies ChangeEntry;
