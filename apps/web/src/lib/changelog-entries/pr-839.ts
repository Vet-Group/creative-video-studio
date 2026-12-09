import type { ChangeEntry } from '../changelog';

export default {
  at: '2026-12-09T11:58:00+07:00',
  kind: 'improved',
  title: 'Video bị từ chối vì ảnh có người thật: nút chạy lại gợi ý mô hình tốt nhất nhận ảnh có người',
  details: [
    'Các mô hình Seedance trên BytePlus không nhận ảnh có người thật. Trước đây nút chạy lại luôn gửi sang Seedance trên fal.ai, thường là lựa chọn đắt nhất. Giờ nút gợi ý mô hình video có điểm cao nhất nhận được ảnh có người (nếu bằng điểm thì chọn mô hình rẻ hơn), kèm tên mô hình và giá trước khi chạy.',
    'Nếu mô hình được gợi ý đổi trong lúc bạn đang xem, việc chạy lại sẽ dừng và báo bạn tải lại trang để xem gợi ý và giá mới.',
  ],
  prs: [839],
  audience: 'all',
} satisfies ChangeEntry;
