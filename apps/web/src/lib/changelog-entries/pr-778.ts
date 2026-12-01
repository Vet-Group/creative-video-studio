import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T16:55:00+07:00',
  kind: 'new',
  title: 'Bộ ảnh listing: giữ y nguyên sản phẩm',
  details: [
    'Bộ ảnh listing có thêm mục "Cách tạo ảnh". Chọn "Giữ y nguyên sản phẩm" thì AI chỉ vẽ bối cảnh mới quanh sản phẩm: hình in, chữ và logo giữ đúng từng điểm ảnh của ảnh gốc, không bị vẽ lại hay méo.',
    'Chế độ này không có các cảnh phải vẽ lại sản phẩm (cận cảnh, cầm trên tay, trên người mẫu, mở hộp). Giá 0,04 USD mỗi ảnh.',
  ],
  href: '/apps/listing-set',
  prs: [778],
  audience: 'all',
} satisfies ChangeEntry;
