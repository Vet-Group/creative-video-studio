import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T23:56:30+07:00',
  kind: 'improved',
  title: 'Tạo ảnh: thanh nhập không còn giật khi trang vừa mở trên điện thoại',
  details: [
    'Trên điện thoại, khi danh sách mô hình và phông chữ tải xong, ô mô tả, các nút chọn và hàng tuỳ chọn không còn bị đẩy xuống vài chục điểm ảnh ngay lúc bạn định bấm.',
    'Hàng nút chọn mô hình giữ nguyên số dòng từ lúc trang mở, và tên mô hình dài được cắt gọn thay vì làm xuống dòng.',
  ],
  prs: [740],
  href: '/image-generation',
  audience: 'all',
} satisfies ChangeEntry;
