import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T10:48:00+07:00',
  kind: 'improved',
  title: 'Video theo kịch bản có thẻ ở Khám phá và tab Ví dụ',
  details: [
    'Mục "Bắt đầu theo việc" ở Khám phá có thêm thẻ "Video kể chuyện cho sản phẩm", mở thẳng ứng dụng Video theo kịch bản.',
    'Ứng dụng có thêm tab Ví dụ với một video ngang 16:9 làm sẵn. Bấm "Dùng ví dụ này" để điền sẵn ảnh sản phẩm, ý tưởng và khung hình của ví dụ.',
  ],
  href: '/apps/storyboard-video',
  prs: [774],
  audience: 'all',
} satisfies ChangeEntry;
