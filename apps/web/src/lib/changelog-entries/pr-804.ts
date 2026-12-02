import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T11:32:00+07:00',
  kind: 'fixed',
  title: 'Sửa bằng cọ: dùng phím mũi tên để xem chỗ khác khi ảnh đang phóng to',
  details: ['Khi ảnh đang phóng to, bấm Tab tới ảnh rồi dùng phím mũi tên để di chuyển tới chỗ cần tô, không cần chuột.'],
  href: '/apps/area-fix',
  prs: [804],
  audience: 'all',
} satisfies ChangeEntry;
