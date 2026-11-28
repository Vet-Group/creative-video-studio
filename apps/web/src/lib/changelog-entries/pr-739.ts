import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-28T22:05:00+07:00',
  kind: 'new',
  title: 'Ứng dụng mới: Ảnh lặp liền mạch',
  details: [
    'Từ một ảnh hoạ tiết, vài dòng mô tả hoặc cả hai, tạo một ô vuông lặp kín: mép trái nối liền mép phải, mép trên nối liền mép dưới, để in tràn lên áo, vải, giấy gói hay ốp lưng.',
    'AI được gọi ba lần mỗi lần chạy (vẽ hoạ tiết rồi sửa đường nối hai lần), nên giá bằng ba ảnh; nút Chạy ghi sẵn giá đó.',
    'Mở ảnh trong Thư viện và bấm "Xem lặp" để thấy nhiều ô ghép cạnh nhau trước khi gửi nhà in.',
  ],
  href: '/apps/seamless-pattern',
  prs: [739],
  audience: 'all',
} satisfies ChangeEntry;
