import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-06T15:00:00+07:00',
  kind: 'fixed',
  title: 'Video Veo 3.1 (Vertex) không còn viền đen khi ảnh khác tỉ lệ',
  details: [
    'Ảnh dọc 3:4 hay ảnh vuông gửi làm video 9:16 hoặc 16:9 trước đây để lại hai dải đen suốt cả clip. Giờ ảnh được cắt giữa cho vừa khung, như các mô hình Kling, Seedance, Grok, Wan và MiniMax.',
  ],
  prs: [830],
  audience: 'all',
} satisfies ChangeEntry;
