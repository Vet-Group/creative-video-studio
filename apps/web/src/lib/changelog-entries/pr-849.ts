import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-24T12:30:00+07:00',
  kind: 'ops',
  title: 'Tắt các mô hình nhà cung cấp đã ngừng, chuyển Nâng cấp ảnh sang bản Topaz mới',
  details: [
    'Đã tắt Seedance 1.5 Pro và Seedance 1.0 Pro trên fal.ai cùng Imagen Product Recontext trên Vertex vì nhà cung cấp không còn phục vụ. Seedance 1.0 Pro trên BytePlus vẫn dùng được.',
    'Nâng cấp ảnh dùng Topaz Precision, cùng giá $0.08 mỗi ảnh. fal.ai gỡ bản cũ vào ngày 16/01/2027.',
  ],
  prs: [849],
  audience: 'admin',
} satisfies ChangeEntry;
