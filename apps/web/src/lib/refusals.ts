// The server's English 4xx reasons that a member can act on, in plain Vietnamese (read by errorText in api.ts).

const KIND_WORD: Record<string, string> = { templates: 'thiết lập', hooks: 'hook', locations: 'bối cảnh', endings: 'cảnh kết' };

// Each pattern matches the text of one route refusal (POST /api/jobs, /api/templates, /api/choices); numbers in it are shown back to the member.
const REFUSALS: [RegExp, (m: RegExpExecArray) => string][] = [
  [/runs at (\d+) fps, outside the (\d+) to (\d+) this model takes/, (m) => `Video có ${m[1]} khung hình/giây, mô hình chỉ nhận ${m[2]} đến ${m[3]}. Hãy xuất lại video ở 30 khung hình/giây rồi tải lên lại.`],
  [/is (\d+)x(\d+), a size this model does not take/, (m) => `Video có kích thước ${m[1]}x${m[2]} px, mô hình không nhận cỡ này. Hãy xuất lại video ở 720p hoặc 1080p rồi tải lên lại.`],
  [/(?:reference video|clip) must last (\d+) to (\d+) seconds on this model/, (m) => `Video phải dài từ ${m[1]} đến ${m[2]} giây với mô hình này. Hãy cắt hoặc chọn video khác rồi tải lên lại.`],
  [/reference video may last at most (\d+) seconds/, (m) => `Khi lấy hướng theo ảnh, video mẫu chỉ được dài tối đa ${m[1]} giây. Hãy cắt ngắn video hoặc chọn hướng theo video.`],
  [/(?:reference video|clip) may be at most (\d+) MB on this model/, (m) => `Video nặng tối đa ${m[1]} MB với mô hình này. Hãy nén hoặc chọn video nhẹ hơn rồi tải lên lại.`],
  [/the preset does not exist or is not enabled/, () => 'Kiểu này đã bị tắt hoặc không còn nữa. Hãy tải lại trang rồi chọn kiểu khác.'],
  [/the model does not exist or is not enabled/, () => 'Mô hình này đã bị tắt hoặc không còn nữa. Hãy tải lại trang rồi chọn mô hình khác.'],
  [/the model is not offered now/, () => 'Mô hình này hiện không được cung cấp. Hãy tải lại trang rồi chọn mô hình khác.'],
  [/the model does not allow this ratio, (resolution|duration) or number of images/, (m) => `Mô hình không nhận tỉ lệ, ${m[1] === 'resolution' ? 'độ phân giải' : 'thời lượng'} hoặc số ảnh này. Hãy đổi lại lựa chọn rồi thử lại.`],
  [/one or more assets were deleted/, () => 'Ảnh hoặc video đầu vào đã bị xoá. Hãy tải lên lại rồi gửi lại.'],
  [/the prompt may be at most (\d+) characters on this model/, (m) => `Mô tả dài tối đa ${m[1]} ký tự với mô hình này. Hãy rút ngắn mô tả rồi thử lại.`],
  [/the model takes at most (\d+) audio clips, (\d+) seconds in all/, (m) => `Mô hình chỉ nhận tối đa ${m[1]} đoạn âm thanh, tổng ${m[2]} giây. Hãy bớt đoạn hoặc cắt ngắn rồi thử lại.`],
  [/the model does not take reference audio/, () => 'Mô hình này không nhận âm thanh mẫu. Hãy bỏ âm thanh hoặc chọn mô hình khác.'],
  [/each audio clip must last at least (\d+) seconds/, (m) => `Mỗi đoạn âm thanh phải dài ít nhất ${m[1]} giây. Hãy chọn đoạn dài hơn.`],
  [/keeps? at most (\d+) (templates|hooks|locations|endings); delete one first/, (m) => `Bạn chỉ giữ được tối đa ${m[1]} ${KIND_WORD[m[2]!]}. Hãy xoá bớt một cái rồi thử lại.`],
  [/only a failed job can be retried/, () => 'Chỉ lượt tạo bị lỗi mới thử lại được. Hãy tải lại danh sách để xem trạng thái mới nhất.'],
  [/a job can be retried only once/, () => 'Lượt này đã được thử lại một lần rồi. Hãy tạo một lượt mới.'],
];

/** The Vietnamese words for a known English refusal of the server, else null. */
export function refusalText(message: string): string | null {
  for (const [re, text] of REFUSALS) {
    const m = re.exec(message);
    if (m) return text(m);
  }
  return null;
}
