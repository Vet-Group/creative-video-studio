import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T09:10:00+07:00',
  kind: 'improved',
  title: 'Các cảnh của video kịch bản nối liền vào nhau',
  details: [
    'Với mô hình nhận khung hình cuối (như Seedance 1.5 Pro), clip của mỗi cảnh kết thúc đúng ở ảnh của cảnh kế tiếp, nên các cảnh chuyển sang nhau liền mạch thay vì mờ dần.',
    'Ở những chỗ nối đó video chuyển thẳng sang cảnh sau; các mô hình khác vẫn mờ chuyển 0,3 giây như trước.',
  ],
  href: '/apps/storyboard-video',
  prs: [821],
  audience: 'all',
} satisfies ChangeEntry;
