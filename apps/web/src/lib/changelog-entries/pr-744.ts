import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-29T03:00:00+07:00',
  kind: 'improved',
  title: 'Ảnh lặp liền mạch: chọn được ô 2K',
  details: [
    'Trang Ảnh lặp liền mạch có thêm ô Độ phân giải: 1K cho ô vuông 1024 px, 2K cho ô 2048 px để in khổ lớn mà không vỡ nét.',
    'Nút Chạy ghi giá theo độ phân giải bạn chọn.',
  ],
  prs: [744],
  href: '/apps/seamless-pattern',
  audience: 'all',
} satisfies ChangeEntry;
