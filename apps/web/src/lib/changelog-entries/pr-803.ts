import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T10:45:00+07:00',
  kind: 'new',
  title: 'Ứng dụng mới: Ảnh ghép nhiều góc',
  details: [
    'Từ một ảnh mặt trước của sản phẩm, tạo một ảnh duy nhất ghép 4, 6 hoặc 9 góc chụp thành lưới (2×2, 3×2 hoặc 3×3), dùng làm ảnh tổng quan ở đầu listing.',
    'Một lượt tạo một ảnh nên tính tiền một ảnh; nút Chạy ghi sẵn giá. Mặt sau và hai bên là AI đoán từ ảnh mặt trước; lưới 9 góc nên chọn 2K để từng ô rõ hơn.',
    'Cần từng góc rõ nét, cỡ lớn? Dùng Ảnh nhiều góc.',
  ],
  href: '/apps/angle-grid',
  prs: [803],
  audience: 'all',
} satisfies ChangeEntry;
