import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-24T16:20:00+07:00',
  kind: 'improved',
  title: 'MiniMax H3 Reference: giá hiển thị gồm cả phí ảnh tham chiếu',
  details: ['fal.ai tính thêm khi dùng từ ba ảnh tham chiếu, tính cả ảnh khung hình cuối. Giá trước khi chạy và chi phí đã ghi nay cộng phần này: khoảng $0.03 với ba ảnh, $0.06 với bốn ảnh. Một hoặc hai ảnh giữ giá cũ.'],
  prs: [852],
  audience: 'all',
} satisfies ChangeEntry;
