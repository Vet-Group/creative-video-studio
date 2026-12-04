import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T20:55:00+07:00',
  kind: 'new',
  title: 'Bản cập nhật mới nằm trong menu tài khoản, không còn bật lên khi vừa vào',
  details: [
    'Bấm vào tên hoặc ảnh đại diện để xem mục "Có gì mới?": ba thay đổi mới nhất, cái chưa xem có nhãn Mới, bấm vào là tới đúng thay đổi đó.',
    'Trang Có gì mới có hình minh hoạ cho từng tính năng, ngày luôn hiện bên cạnh khi cuộn, và bấm vào giờ của một thay đổi để lấy đường dẫn gửi cho người khác.',
  ],
  href: '/changelog',
  media: 'changelog-pr-812.webp',
  prs: [812],
  audience: 'all',
} satisfies ChangeEntry;
