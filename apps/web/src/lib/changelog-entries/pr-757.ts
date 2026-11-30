import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-30T01:30:00+07:00',
  kind: 'improved',
  title: 'Ảnh lặp liền mạch rẻ hơn',
  details: ['Mỗi lần chạy giờ tính giá hai ảnh thay vì ba, vì ứng dụng tự ghép mép mà không cần gọi AI thêm. Nút Chạy ghi sẵn giá mới.'],
  href: '/apps/seamless-pattern',
  prs: [757],
  audience: 'all',
} satisfies ChangeEntry;
