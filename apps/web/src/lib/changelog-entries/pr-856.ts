import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-25T06:50:00+07:00',
  kind: 'ops',
  title: 'Cài đặt: không bật lại được mô hình đã bị nhà cung cấp ngừng',
  details: ['Seedance 1.5 Pro và Product Recontext (Vertex) không còn chạy được, nên ô bật của chúng bị khoá và ghi rõ lý do. "Bật tất cả" cũng bỏ qua hai mô hình này.'],
  prs: [856],
  audience: 'admin',
} satisfies ChangeEntry;
