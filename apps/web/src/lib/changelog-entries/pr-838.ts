import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-09T09:40:00+07:00',
  kind: 'improved',
  title: 'Tạo video chọn sẵn Seedance 2.0 (BytePlus) khi công ty còn gói đã mua',
  details: [
    'Công ty đã mua trước một gói Seedance 2.0 trên BytePlus, hết hạn ngày 01/02/2027. Khi gói còn token, Tạo video và Marketing Studio chọn sẵn mô hình này để gói không bị bỏ phí. Nếu credit Vertex đang dùng hết hạn trước gói thì mô hình Vertex vẫn được chọn sẵn cho đến lúc đó.',
    'Bạn vẫn đổi được sang mô hình khác như thường. Mô hình này không nhận ảnh có người thật: với ảnh như vậy hãy chọn mô hình khác.',
  ],
  prs: [838],
  audience: 'all',
} satisfies ChangeEntry;
