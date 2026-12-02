import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T08:00:00+07:00',
  kind: 'improved',
  title: 'Video kịch bản đúng khung, nút trong Lịch sử dễ chạm hơn',
  details: [
    'Video đã ghép của kịch bản giữ đúng tỉ lệ trên iPad và máy tính, không còn hai dải xám hai bên.',
    'Trên điện thoại và iPad, các nút của mỗi việc trong bảng Lịch sử (Mở kịch bản, Dùng lại, Thử lại) cao đủ 44 px để bấm.',
  ],
  href: '/apps/storyboard-video',
  prs: [798],
  audience: 'all',
} satisfies ChangeEntry;
