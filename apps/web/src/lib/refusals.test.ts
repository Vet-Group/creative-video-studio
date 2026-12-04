// refusalText: each English refusal of the jobs, templates and choices routes, with its real server text, in Vietnamese.
import { expect, test } from 'vitest';
import { refusalText } from './refusals';

const cases: [string, string][] = [
  ['the reference video runs at 97 fps, outside the 23 to 60 this model takes', 'Video có 97 khung hình/giây, mô hình chỉ nhận 23 đến 60. Hãy xuất lại video ở 30 khung hình/giây rồi tải lên lại.'],
  ['the reference video is 540x960, a size this model does not take', 'Video có kích thước 540x960 px, mô hình không nhận cỡ này. Hãy xuất lại video ở 720p hoặc 1080p rồi tải lên lại.'],
  ['the reference video must last 3 to 15 seconds on this model', 'Video phải dài từ 3 đến 15 giây với mô hình này. Hãy cắt hoặc chọn video khác rồi tải lên lại.'],
  ['the clip must last 3 to 10 seconds on this model', 'Video phải dài từ 3 đến 10 giây với mô hình này. Hãy cắt hoặc chọn video khác rồi tải lên lại.'],
  ['with the orientation of the image the reference video may last at most 10 seconds', 'Khi lấy hướng theo ảnh, video mẫu chỉ được dài tối đa 10 giây. Hãy cắt ngắn video hoặc chọn hướng theo video.'],
  ['the reference video may be at most 200 MB on this model', 'Video nặng tối đa 200 MB với mô hình này. Hãy nén hoặc chọn video nhẹ hơn rồi tải lên lại.'],
  ['the clip may be at most 100 MB on this model', 'Video nặng tối đa 100 MB với mô hình này. Hãy nén hoặc chọn video nhẹ hơn rồi tải lên lại.'],
  ['the model does not exist or is not enabled', 'Mô hình này đã bị tắt hoặc không còn nữa. Hãy tải lại trang rồi chọn mô hình khác.'],
  ['the preset does not exist or is not enabled', 'Kiểu này đã bị tắt hoặc không còn nữa. Hãy tải lại trang rồi chọn kiểu khác.'],
  ['the model is not offered now: its duplicate twin serves in its place', 'Mô hình này hiện không được cung cấp. Hãy tải lại trang rồi chọn mô hình khác.'],
  ['the model does not allow this ratio, duration or number of images', 'Mô hình không nhận tỉ lệ, thời lượng hoặc số ảnh này. Hãy đổi lại lựa chọn rồi thử lại.'],
  ['the model does not allow this ratio, resolution or number of images', 'Mô hình không nhận tỉ lệ, độ phân giải hoặc số ảnh này. Hãy đổi lại lựa chọn rồi thử lại.'],
  ['one or more assets were deleted', 'Ảnh hoặc video đầu vào đã bị xoá. Hãy tải lên lại rồi gửi lại.'],
  ['the prompt may be at most 2500 characters on this model', 'Mô tả dài tối đa 2500 ký tự với mô hình này. Hãy rút ngắn mô tả rồi thử lại.'],
  ['the model takes at most 3 audio clips, 15 seconds in all', 'Mô hình chỉ nhận tối đa 3 đoạn âm thanh, tổng 15 giây. Hãy bớt đoạn hoặc cắt ngắn rồi thử lại.'],
  ['the model does not take reference audio', 'Mô hình này không nhận âm thanh mẫu. Hãy bỏ âm thanh hoặc chọn mô hình khác.'],
  ['each audio clip must last at least 2 seconds', 'Mỗi đoạn âm thanh phải dài ít nhất 2 giây. Hãy chọn đoạn dài hơn.'],
  ['you can keep at most 50 templates; delete one first', 'Bạn chỉ giữ được tối đa 50 thiết lập. Hãy xoá bớt một cái rồi thử lại.'],
  ['you can keep at most 50 hooks; delete one first', 'Bạn chỉ giữ được tối đa 50 hook. Hãy xoá bớt một cái rồi thử lại.'],
  ['the owner keeps at most 50 locations; delete one first', 'Bạn chỉ giữ được tối đa 50 bối cảnh. Hãy xoá bớt một cái rồi thử lại.'],
  ['you can keep at most 50 endings; delete one first', 'Bạn chỉ giữ được tối đa 50 cảnh kết. Hãy xoá bớt một cái rồi thử lại.'],
  ['only a failed job can be retried', 'Chỉ lượt tạo bị lỗi mới thử lại được. Hãy tải lại danh sách để xem trạng thái mới nhất.'],
  ['a job can be retried only once, and a retry cannot be retried', 'Lượt này đã được thử lại một lần rồi. Hãy tạo một lượt mới.'],
];

test.each(cases)('says "%s" in Vietnamese', (server, text) => {
  expect(refusalText(server)).toBe(text);
});

test('an English reason that is not in the table, or one that is not a refusal text, is null', () => {
  expect(refusalText('workspace_changed')).toBeNull();
  expect(refusalText('the prompt must have 1 to 2500 characters')).toBeNull();
  expect(refusalText('a Run takes at most 4 images')).toBeNull();
  expect(refusalText('HTTP 400')).toBeNull();
});
