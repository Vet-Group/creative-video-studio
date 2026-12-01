import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T01:35:00+07:00',
  kind: 'improved',
  title: 'Sửa bằng cọ: có cục tẩy, phím tắt và nút xem ảnh gốc',
  details: [
    'Chọn "Tẩy" để xoá bớt chỗ lỡ tô lấn ra ngoài mà không phải xoá hết. Nếu lỡ tẩy hết vùng tô, nút Xong sẽ báo thay vì gửi một vùng trống.',
    'Giữ nút hình con mắt ở góc ảnh để xem ảnh gốc dưới lớp tô; thả ra là lớp tô hiện lại. Khi dùng chuột hoặc bút, một vòng tròn đúng cỡ cọ đi theo con trỏ.',
    'Phím tắt trên máy tính: B tô, E tẩy, [ và ] đổi cỡ cọ, Ctrl+Z xoá nét cuối, Ctrl+Shift+Z làm lại. Ảnh cũng không còn nhảy lên sau nét tô đầu tiên.',
  ],
  href: '/apps/area-fix',
  prs: [794],
  audience: 'all',
} satisfies ChangeEntry;
