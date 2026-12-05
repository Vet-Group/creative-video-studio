import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T18:00:00+07:00',
  kind: 'fixed',
  title: 'Tiền AI viết kịch bản tính vào khoá truy cập đã tạo kịch bản',
  details: [
    'Kịch bản do Claude Code hay script tạo bằng khoá truy cập giờ ghi cả tiền AI viết và viết lại kịch bản vào khoá đó, nên hạn mức tháng của khoá tính đủ, như phân tích video.',
    'Kịch bản tạo trên web vẫn tính cho người tạo, kể cả khi sau đó được viết lại bằng khoá.',
  ],
  prs: [828],
  audience: 'admin',
} satisfies ChangeEntry;
