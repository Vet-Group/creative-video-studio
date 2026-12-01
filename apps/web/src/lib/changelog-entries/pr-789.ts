import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-01T23:00:00+07:00',
  kind: 'new',
  title: 'Video theo kịch bản làm được video liền mạch trong một lần tạo',
  details: [
    'Nút Làm video liền mạch nằm cạnh nút Làm video: AI làm cả kịch bản thành một video, mỗi cảnh 3 giây, cảnh nối cảnh mượt và có âm thanh, không cần ghép clip.',
    'Giá luôn ghi trên nút (khoảng $0.47 mỗi cảnh, 4 cảnh là $1.88) và trang hỏi lại trước khi làm. Video liền mạch tính như mỗi cảnh một clip vào lượt clip trong ngày; nếu bị lỗi thì được hoàn tiền.',
    'Cách làm cũ, mỗi cảnh một clip rồi ghép lại, vẫn giữ nguyên.',
  ],
  href: '/apps/storyboard-video',
  prs: [789],
  audience: 'all',
} satisfies ChangeEntry;
