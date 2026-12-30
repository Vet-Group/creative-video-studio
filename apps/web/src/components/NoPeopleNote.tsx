/**
 * Shown under the model while the form has photos and the model refuses one with a real person in it (GET /api/models `noPeople`).
 * `person`: the form needs its model photo, so the way out is another model.
 */
export const NoPeopleNote = ({ person = false }: { person?: boolean }) => (
  <p className="help">Mô hình này từ chối ảnh có người thật. {person ? 'Hãy chọn mô hình khác nếu ảnh người mẫu là người thật.' : 'Hãy dùng ảnh chỉ có sản phẩm, hoặc chọn mô hình khác.'}</p>
);
