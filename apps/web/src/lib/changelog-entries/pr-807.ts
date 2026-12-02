import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-02T13:26:00+07:00',
  kind: 'fixed',
  title: 'Sửa bằng cọ: vẽ theo ảnh mẫu không còn sót lại hình in sai cũ',
  details: ['Khi dùng ảnh mẫu đúng, chỗ đã tô được xoá sạch trước khi AI vẽ lại, nên không còn sót chữ hay vết của hình in sai bên cạnh thiết kế mới.'],
  href: '/apps/area-fix',
  prs: [807],
  audience: 'all',
} satisfies ChangeEntry;
