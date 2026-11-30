import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-11-30T23:41:00+07:00',
  kind: 'improved',
  title: 'Vùng an toàn TikTok rộng hơn, hướng dẫn TikTok chính xác hơn',
  details: [
    'Khung vùng an toàn TikTok khi xem video 9:16 trong Thư viện nay theo mẫu quảng cáo của TikTok: chừa 240 px phía trên, 660 px phía dưới và 120 px mỗi bên. Chữ và logo nằm trong khung sẽ không bị nút bấm hay phần mô tả che.',
    'Phần hướng dẫn TikTok đã sửa lại: một quảng cáo nên dài khoảng 15–30 giây, ghép từ 2–3 clip (5–10 giây chỉ để thử hook); cần gây chú ý trong 3 giây đầu; nên thêm âm thanh khi dựng vì TikTok là nền tảng bật tiếng. Kiểm ảnh TikTok Shop giờ xem cả nền ảnh (nên là nền trắng hoặc rất sáng) và nhận file WebP.',
    'Mỗi trang chính có tiêu đề riêng trên tab và khi dán liên kết vào Lark hay Zalo; ứng dụng không còn xuất hiện trên công cụ tìm kiếm.',
  ],
  href: '/library',
  prs: [766],
  audience: 'all',
} satisfies ChangeEntry;
