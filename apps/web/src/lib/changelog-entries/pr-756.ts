import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-30T00:30:00+07:00',
  kind: 'fixed',
  title: 'Ảnh lặp liền mạch: hết vết cắt ngang',
  details: [
    'Trước đây ô hoạ tiết thường có một đường cắt thẳng ngang qua, khoảng một phần tư từ dưới lên, thấy rõ khi bấm "Xem lặp". Giờ ứng dụng tự ghép các mép ở chỗ nền trống giữa các hoạ tiết, nên ô lặp kín, không lộ vết cắt.',
    'Giá mỗi lần chạy giữ nguyên.',
  ],
  href: '/apps/seamless-pattern',
  prs: [756],
  audience: 'all',
} satisfies ChangeEntry;
