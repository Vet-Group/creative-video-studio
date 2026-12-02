import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T07:20:00+07:00',
  kind: 'fixed',
  title: 'Video theo kịch bản: nút xem video trong Thư viện mở đúng video',
  details: [
    'Kịch bản đã ghép xong có nút Xem trong Thư viện, mở thẳng video liền mạch (hoặc clip cảnh 1) thay vì một trang không tồn tại.',
    'Link mở một kết quả trong Thư viện (từ thông báo xong việc, Khám phá hay kịch bản) giờ mở đúng kết quả cả khi nó đã cũ, không chỉ khi còn trong 24 mục mới nhất.',
  ],
  href: '/apps/storyboard-video',
  prs: [796],
  audience: 'all',
} satisfies ChangeEntry;
