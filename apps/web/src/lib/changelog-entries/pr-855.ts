import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-25T06:20:00+07:00',
  kind: 'improved',
  title: 'Giá trước khi chạy tính đủ phí ảnh tham chiếu',
  details: [
    'Các trang tạo ảnh nay cộng phí của từng ảnh tham chiếu thêm (Seedream, GPT Image 2.5, Nano Banana 2.1), đúng bằng số tiền được ghi khi chạy.',
    'MiniMax H3 Reference tính phí theo hình dạng thật của ảnh mới tải lên: ảnh vuông rẻ hơn, ảnh rất dài đắt hơn. Ảnh đã tải lên từ trước giữ cách tính cũ.',
    'Grok Imagine Reference cộng $0.002 mỗi ảnh, Gemini Omni Flash cộng khoảng $0.002 mỗi ảnh và $0.009 mỗi giây video tham chiếu.',
  ],
  prs: [855],
  audience: 'all',
} satisfies ChangeEntry;
