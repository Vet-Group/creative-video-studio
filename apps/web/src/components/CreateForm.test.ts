// Why Run is disabled on Create Video: the first stop, in the order the form is filled.
import { expect, test } from 'vitest';
import { runReason } from './CreateForm';

const ok = {
  loading: false,
  modelsLoaded: true,
  priced: 'ready' as 'ready' | 'loading' | 'failed',
  chosen: { supported: true, maxImages: 4, endMaxSec: 10, endMaxImages: 2 },
  images: 1,
  wordsOnly: false,
  preset: false,
  tooMany: false,
  clipsOver: false,
  takes: null,
  endOver: false,
  endImagesOver: false,
  promptOk: true,
  tooLong: null,
};

test('a form that can run has no reason', () => {
  expect(runReason(ok)).toBeNull();
  // A model with a text twin runs from the prompt alone.
  expect(runReason({ ...ok, images: 0, wordsOnly: true })).toBeNull();
});

test('each stop names what to do, the earliest in the form first', () => {
  const text = (over: Partial<typeof ok>) => runReason({ ...ok, ...over })?.text;
  expect(text({ loading: true, chosen: undefined })).toBe('Đang tải cài đặt đã dùng...');
  expect(text({ chosen: undefined, modelsLoaded: false })).toBe('Đang tải danh sách mô hình...');
  expect(text({ chosen: undefined })).toBe('Chọn một mô hình.');
  expect(text({ images: 0, promptOk: false })).toBe('Tải lên ít nhất 1 ảnh sản phẩm.');
  expect(text({ images: 0, wordsOnly: true, preset: true })).toBe('Mẫu cần ít nhất 1 ảnh sản phẩm. Bỏ chọn mẫu để tạo video chỉ từ mô tả.');
  expect(text({ chosen: { ...ok.chosen, supported: false }, tooMany: true })).toMatch(/^Mô hình này không tạo được clip/);
  expect(text({ promptOk: false })).toBe('Viết mô tả cho video, hoặc chọn một mẫu.');
});

test('Run waits for the price of what the form asks now, and a failed load says so', () => {
  expect(runReason({ ...ok, priced: 'loading' })?.text).toBe('Đang tải danh sách mô hình...');
  expect(runReason({ ...ok, images: 0, priced: 'loading' })?.text).toBe('Tải lên ít nhất 1 ảnh sản phẩm.');
  expect(runReason({ ...ok, chosen: undefined, modelsLoaded: false, priced: 'failed' })?.text).toBe('Không tải được danh sách mô hình.');
});

test('a stop already shown next to its field is pointed to, not repeated', () => {
  expect(runReason({ ...ok, tooMany: true })).toEqual({ text: 'Mô hình này nhận tối đa 4 ảnh.', near: 'images' });
  expect(runReason({ ...ok, clipsOver: true, takes: { max: 3, seconds: 15 } })).toEqual({ text: 'Mô hình này nhận tối đa 3 tệp âm thanh, tổng 15 giây.', near: 'clips' });
  expect(runReason({ ...ok, endOver: true })).toEqual({ text: 'Mô hình này chỉ nhận khung hình cuối cho clip tối đa 10 giây.', near: 'end' });
  expect(runReason({ ...ok, endImagesOver: true })).toEqual({ text: 'Mô hình này chỉ nhận khung hình cuối khi có tối đa 2 ảnh. Bỏ bớt ảnh hoặc bỏ khung hình cuối.', near: 'end' });
  expect(runReason({ ...ok, promptOk: false, tooLong: 'Mô tả dài quá.' })).toEqual({ text: 'Mô tả dài quá.', near: 'prompt' });
  // The stops with no message of their own carry no field, so the line above Run shows them.
  expect(runReason({ ...ok, images: 0 })?.near).toBeUndefined();
  expect(runReason({ ...ok, promptOk: false })?.near).toBeUndefined();
});
