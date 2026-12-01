import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T23:30:00+07:00',
  kind: 'new',
  title: 'Ứng dụng mới: Sửa bằng cọ',
  details: [
    'Tô lên chỗ bị sai trên ảnh (chữ méo, logo đổi hình, chi tiết sản phẩm bị đổi) và ghi cần vẽ gì ở đó. AI chỉ vẽ lại vùng đã tô, phần còn lại của ảnh giữ nguyên.',
    'Bấm "Sửa bằng cọ" trên một ảnh trong Lịch sử hoặc Thư viện để mở sẵn ảnh đó, tô vùng cần sửa, ghi mô tả rồi bấm Chạy. Mỗi lần chạy giá cố định 0,04 USD.',
  ],
  href: '/apps/area-fix',
  prs: [788],
  audience: 'all',
} satisfies ChangeEntry;
