import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-05T09:00:00+07:00',
  kind: 'improved',
  title: 'Mockup thảm tròn, tranh canvas và áo thun in đúng y file thiết kế',
  details: [
    'Trong Mockup hàng loạt, ba sản phẩm này giờ dùng chính file thiết kế của bạn: AI chỉ vẽ cảnh và sản phẩm, rồi file được in thẳng lên vùng in theo nếp vải và ánh sáng. Chữ, màu và từng chi tiết không còn bị vẽ lại, đổi chỗ hay cắt mất.',
    'Áo thun luôn là áo trắng; thiết kế có nền không trong suốt sẽ hiện ra như một tấm in. Cốc, ornament, chăn và khi dùng ảnh sản phẩm trơn vẫn do AI vẽ như trước. Giá không đổi.',
  ],
  prs: [823],
  audience: 'all',
} satisfies ChangeEntry;
