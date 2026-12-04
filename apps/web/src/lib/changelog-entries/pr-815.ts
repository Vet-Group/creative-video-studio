import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T00:30:00+07:00',
  kind: 'new',
  title: 'Tính năng vừa ra mắt có thẻ giới thiệu ngay trên trang của nó',
  details: [
    'Trong hai tuần đầu, trang của một tính năng mới hiện một thẻ nhỏ nói nó làm gì, kèm nút Xem chi tiết tới đúng bản cập nhật.',
    'Bấm Đóng là thẻ không hiện lại nữa.',
  ],
  media: 'changelog-pr-815.jpg',
  prs: [815],
  audience: 'all',
} satisfies ChangeEntry;
