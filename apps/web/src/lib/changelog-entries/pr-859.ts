import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-30T18:15:00+07:00',
  kind: 'improved',
  title: 'Báo trước khi mô hình từ chối ảnh có người',
  details: ['Khi chọn Seedance 2.0 hoặc 2.5 và đã có ảnh, Tạo video và Marketing Studio nhắc ngay dưới ô chọn mô hình rằng mô hình này từ chối ảnh có người thật, để bạn đổi ảnh hoặc đổi mô hình trước khi bấm Chạy.', 'Video theo kịch bản và các ứng dụng Admin tự tạo cũng nhắc như vậy trước khi bạn bấm chạy.'],
  prs: [859],
  audience: 'all',
} satisfies ChangeEntry;
