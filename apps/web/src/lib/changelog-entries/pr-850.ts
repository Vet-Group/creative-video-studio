import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-24T13:15:00+07:00',
  kind: 'ops',
  title: 'Thêm Nano Banana 3 và PixVerse V7, đang tắt',
  details: [
    'Nano Banana 3 có trên Vertex và fal.ai với đúng giá của Nano Banana 2.1, hiện chỉ dành cho Tạo ảnh. PixVerse V7 tạo video 720p với giá $0.0711 mỗi giây, âm thanh không tính thêm.',
    'Chưa chạy thử trên API thật. Khi muốn thử, bật từng mô hình trong Quản trị > Cài đặt, tạo một kết quả, rồi tắt lại nếu chưa đạt.',
  ],
  prs: [850],
  audience: 'admin',
} satisfies ChangeEntry;
