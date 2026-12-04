import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-04T23:50:00+07:00',
  kind: 'new',
  title: 'Cho biết một bản cập nhật có hữu ích không',
  details: [
    'Dưới mỗi thay đổi trên trang Có gì mới có nút 👍 và 👎; bấm lại nút đã chọn để bỏ chọn.',
    'Chọn 👎 thì có thể viết vài chữ điều gì chưa ổn, góp ý đó hiện trên bảng Góp ý kèm đường dẫn về đúng thay đổi.',
  ],
  href: '/changelog',
  media: 'changelog-pr-814.jpg',
  prs: [814],
  audience: 'all',
} satisfies ChangeEntry;
