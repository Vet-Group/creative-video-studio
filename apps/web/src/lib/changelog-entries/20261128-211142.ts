import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T21:11:42+07:00',
  kind: 'improved',
  title: 'Thư viện: tải nhiều mục kèm bảng prompts.csv',
  details: [
    'Tệp .zip tải nhiều mục giờ có thêm prompts.csv: mỗi tệp một dòng gồm loại, mô hình, tỉ lệ, thời lượng hoặc độ phân giải, prompt, người tạo, cửa hàng, ngày tạo và chi phí.',
    'Mở được trực tiếp bằng Excel hoặc Google Sheets, giúp nhóm quảng cáo biết mỗi tệp được tạo ra như thế nào.',
  ],
  prs: [737],
  href: '/library',
  audience: 'all',
} satisfies ChangeEntry;
