import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T10:45:00+07:00',
  kind: 'improved',
  title: 'Sửa bằng cọ: phóng to ảnh để tô chỗ nhỏ cho chính xác',
  details: [
    'Bấm nút + và − ở góc ảnh để phóng to tới 4 lần; trên điện thoại và iPad, chụm hai ngón để phóng to và dùng hai ngón để kéo ảnh.',
    'Trên máy tính: phím + và − để phóng to thu nhỏ, phím 0 để xem cả ảnh, giữ Space rồi kéo chuột để di chuyển ảnh. Nét tô vẫn đúng chỗ ở mọi mức phóng to.',
  ],
  href: '/apps/area-fix',
  prs: [802],
  audience: 'all',
} satisfies ChangeEntry;
