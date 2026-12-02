import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T12:29:00+07:00',
  kind: 'fixed',
  title: 'Sửa bằng cọ: vùng vẽ theo ảnh mẫu khớp màu với phần còn lại của ảnh',
  details: ['Khi dùng ảnh mẫu đúng, vùng đã tô không còn sáng hơn hay tối hơn phần áo xung quanh: màu được chỉnh theo ảnh gốc trước khi ghép lại.'],
  href: '/apps/area-fix',
  prs: [806],
  audience: 'all',
} satisfies ChangeEntry;
