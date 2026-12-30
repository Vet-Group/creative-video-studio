/** The way out of the refusal in each form: `person` needs its model photo, `scenes` sends the storyboard's generated stills (a redo keeps the person), only an
 * Admin changes the model of a custom app (`fixed`). */
const WAY_OUT = {
  product: 'Hãy dùng ảnh chỉ có sản phẩm, hoặc chọn mô hình khác.',
  person: 'Hãy chọn mô hình khác nếu ảnh người mẫu là người thật.',
  scenes: 'Ảnh cảnh có người do AI tạo cũng có thể bị từ chối: hãy chọn mô hình khác nếu kịch bản có người.',
  fixed: 'Hãy dùng ảnh không có người thật, hoặc báo Admin đổi mô hình của ứng dụng.',
};

/** Shown before the Run while the model refuses a photo with a real person in it (`noPeople` of GET /api/models and of a board's models). */
export const NoPeopleNote = ({ form = 'product' }: { form?: keyof typeof WAY_OUT }) => <p className="help">Mô hình này từ chối ảnh có người thật. {WAY_OUT[form]}</p>;
