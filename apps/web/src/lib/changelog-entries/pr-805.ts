import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T11:44:00+07:00',
  kind: 'new',
  title: 'Sửa bằng cọ: thêm ảnh mẫu đúng để AI vẽ lại logo, hình in y như mẫu',
  details: [
    'Thêm design gốc, logo hoặc ảnh sản phẩm đúng vào ô "Ảnh mẫu đúng (tuỳ chọn)". AI chỉ vẽ lại vùng đã tô theo đúng ảnh mẫu, phần còn lại của ảnh giữ nguyên từng điểm ảnh.',
    'Tô phủ hết chỗ hình in sai và rộng hơn một chút: hình mới chỉ hiện trong vùng đã tô. Giá vẫn $0.04 một ảnh.',
  ],
  href: '/apps/area-fix',
  prs: [805],
  audience: 'all',
} satisfies ChangeEntry;
