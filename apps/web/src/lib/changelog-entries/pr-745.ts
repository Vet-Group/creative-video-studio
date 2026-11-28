import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T20:14:23+07:00',
  kind: 'improved',
  title: 'Kết nối AI: thấy rõ vì sao một khoá chưa kết nối được',
  details: [
    'Khi khoá được dán sai hoặc thiếu ký tự, mục Hoạt động gần đây của khoá đó hiện dòng "Bị chặn: khoá chép sai hoặc thiếu ký tự", để biết ngay cần chép lại khoá.',
    'Khoá viết "bearer" chữ thường hoặc có hai dấu cách sau "Bearer" giờ vẫn dùng được.',
  ],
  prs: [745],
  audience: 'admin',
} satisfies ChangeEntry;
