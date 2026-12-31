// What a failed job says to a Member and to an Admin, and when its retry button is offered.
import { CANCELED_ERROR } from '@cvs/core/ledger';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { TrayJob } from '@/lib/api';
import { providerRefusal } from '@/lib/job-failure';
import { boardHref, canRetry, canRetryOnTwin, isCanceled, JobFailureNote, twinRetryText } from './JobFailure';

const RAW =
  'byteplus submit: HTTP 400 {"error":{"code":"InputImageSensitiveContentDetected.PrivacyInformation","message":"The request failed because the input image \'content[1]\' may contain real person.","param":"content[1]","type":"BadRequest"}}';
const REAL_PERSON = 'Mô hình này không nhận ảnh có người thật. Hãy dùng ảnh chỉ có sản phẩm, hoặc chọn mô hình khác.';
const GENERIC = 'Không tạo được clip. Hãy thử lại, hoặc đổi ảnh hay mô hình.';

const job = (over: Partial<TrayJob>): TrayJob =>
  ({ id: 'j1', status: 'failed', error: null, failureReason: null, resolution: null, retryOf: null, retried: false, ...over }) as TrayJob;
const refused = (error: string) => job({ error, failureReason: providerRefusal(error)?.reason ?? null });

test('a Member sees the real-person sentence and not the raw error', () => {
  const html = renderToStaticMarkup(<JobFailureNote job={refused(RAW)} isAdmin={false} />);
  expect(html).toContain(REAL_PERSON);
  expect(html).not.toContain(GENERIC);
  expect(html).not.toContain('InputImageSensitiveContentDetected');
});

test('another input-image refusal gets the sensitive-content sentence', () => {
  const html = renderToStaticMarkup(<JobFailureNote job={refused(RAW.replace('.PrivacyInformation', '.Other'))} isAdmin={false} />);
  expect(html).toContain('Ảnh bị nhà cung cấp từ chối vì nội dung nhạy cảm. Hãy đổi ảnh hoặc chọn mô hình khác.');
});

test('an Admin sees the provider code and keeps the raw error folded under it', () => {
  const html = renderToStaticMarkup(<JobFailureNote job={refused(RAW)} isAdmin />);
  expect(html).toContain(REAL_PERSON);
  expect(html).toMatch(/<details[^>]*><summary>byteplus · InputImageSensitiveContentDetected\.PrivacyInformation<\/summary>byteplus submit: HTTP 400/);
  expect(html).not.toMatch(/<p class="muted">byteplus submit/);
});

test('any other failure keeps the generic sentence, and an Admin the raw error as before', () => {
  const html = renderToStaticMarkup(<JobFailureNote job={job({ error: 'boom' })} isAdmin />);
  expect(html).toContain(GENERIC);
  expect(html).toContain('<p class="muted">boom</p>');
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: 'boom' })} isAdmin={false} />)).not.toContain('boom');
});

// The fal 422s Kling Motion Control returned on prod, as the worker stores them.
const NO_BODY_IMAGE =
  'fal result: HTTP 422 {"detail":[{"loc":["body"],"msg":"Image recognition failed. Please make sure your image meets the requirements. Error: No complete upper body detected in the image; ensure the upper body is clearly visible.","type":"value_error"}]}';
const NO_BODY_VIDEO =
  'fal result: HTTP 422 {"detail":[{"loc":["body"],"msg":"The input was rejected, No complete upper body detected in the video; ensure the upper body is clearly visible.","type":"value_error"}]}';
const SHORT_MOTION =
  'fal result: HTTP 422 {"detail":[{"loc":["body"],"msg":"The input was rejected, The duration of continuous valid motion is too short; it should last at least 3 second.","type":"value_error"}]}';

test('a Motion Control input the model cannot read says what to change, and offers no same-input retry', () => {
  for (const [error, words] of [
    [NO_BODY_IMAGE, 'nửa thân trên của người trong ảnh'],
    [NO_BODY_VIDEO, 'nửa thân trên của người trong video chuyển động'],
    [SHORT_MOTION, 'ít nhất 3 giây chuyển động liên tục'],
  ] as const) {
    const html = renderToStaticMarkup(<JobFailureNote job={refused(error)} isAdmin={false} />);
    expect(html).toContain(words);
    expect(html).not.toContain(GENERIC);
    expect(canRetry(refused(error))).toBe(false);
    expect(canRetryOnTwin({ ...refused(error), twin: { modelId: 'x', label: 'x', provider: 'fal', estimateUsd: '1' } })).toBe(false);
  }
});

test('a clip Google withheld under its safety rules asks for a new description instead of the generic line, and offers no same-input retry', () => {
  const error = "Vertex Omni interaction failed: Unable to show the generated video. The output contains sexual content that violates Google's Responsible AI practices. Try rephrasing the prompt.";
  const html = renderToStaticMarkup(<JobFailureNote job={refused(error)} isAdmin={false} />);
  expect(html).toContain('Google chặn kết quả vì cho rằng có nội dung nhạy cảm');
  expect(html).not.toContain(GENERIC);
  expect(canRetry(refused(error))).toBe(false);
  expect(renderToStaticMarkup(<JobFailureNote job={refused(error)} isAdmin />)).toContain('<summary>vertex · Responsible AI</summary>');
});

test('a failure the ledger closed at $0 tells the member it was not charged, and one still holding its estimate does not', () => {
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: 'boom', unbilled: true })} isAdmin={false} />)).toContain('Lượt này không bị tính phí.');
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: 'boom', unbilled: false })} isAdmin={false} />)).not.toContain('không bị tính phí');
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: CANCELED_ERROR, unbilled: true })} isAdmin={false} />)).toBe('');
});

test('a failed card offers to copy what a report needs, and a canceled one does not', () => {
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: 'boom' })} isAdmin={false} />)).toContain('>Chép thông tin lỗi</button>');
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error: CANCELED_ERROR })} isAdmin={false} />)).toBe('');
});

test('Thử lại is offered for a failed job once, and never for a refused input image', () => {
  expect(canRetry(job({ error: 'boom' }))).toBe(true);
  expect(canRetry(job({ status: 'timed_out' }))).toBe(true);
  expect(canRetry(job({ error: 'fal result: HTTP 504 {}', failureReason: 'provider_down' }))).toBe(true);
  expect(canRetry(job({ retried: true }))).toBe(false);
  expect(canRetry(job({ retryOf: 'j0' }))).toBe(false);
  expect(canRetry(job({ status: 'succeeded' }))).toBe(false);
  expect(canRetry(refused(RAW))).toBe(false);
});

test('a seamless storyboard video has no retry, not even on a twin, and links to its board instead', () => {
  const twin = { modelId: 'seedance-1.0-pro', label: 'Seedance 1.0 Pro', provider: 'fal', estimateUsd: '0.6200' };
  const seamless = { seamless: true, batch: 'b-1' };
  expect(canRetry(job({ error: 'boom', ...seamless }))).toBe(false);
  expect(canRetryOnTwin({ ...refused(RAW), twin, ...seamless })).toBe(false);
  expect(boardHref(job(seamless))).toBe('/apps/storyboard-video?board=b-1');
  expect(boardHref(job({ seamless: true, batch: null }))).toBeNull();
  expect(boardHref(job({ seamless: false, batch: 'b-1' }))).toBeNull(); // a plain clip of a board retries as before
  expect(canRetry(job({ error: 'boom', seamless: false, batch: 'b-1' }))).toBe(true);
});

test('a job refused for a real person can go once to its fal twin, with the twin run priced in the question', () => {
  const twin = { modelId: 'seedance-1.0-pro', label: 'Seedance 1.0 Pro', provider: 'fal', estimateUsd: '0.6200' };
  expect(canRetryOnTwin({ ...refused(RAW), twin })).toBe(true);
  expect(canRetryOnTwin({ ...refused(RAW), status: 'timed_out', twin })).toBe(true);
  expect(canRetryOnTwin(refused(RAW))).toBe(false); // no enabled twin
  expect(canRetryOnTwin({ ...refused(RAW), twin, retried: true })).toBe(false);
  expect(canRetryOnTwin({ ...refused(RAW), twin, retryOf: 'j0' })).toBe(false);
  expect(canRetryOnTwin({ ...refused(RAW), twin, status: 'succeeded' })).toBe(false);
  expect(canRetryOnTwin({ ...refused(RAW.replace('.PrivacyInformation', '.Other')), twin })).toBe(false); // another refusal is not a real person
  expect(canRetryOnTwin(job({ error: 'boom', twin }))).toBe(false);
  expect(twinRetryText({ ...refused(RAW), twin })).toEqual({ button: 'Chạy lại trên fal.ai', ask: 'Chạy lại lượt tạo này bằng Seedance 1.0 Pro trên fal.ai (nhận ảnh có người thật) với giá khoảng $0.62?' });
  // A video refused for a real person may go to a model on another provider, which the text names.
  expect(twinRetryText({ ...refused(RAW), twin: { ...twin, label: 'Veo 3.1', provider: 'vertex', estimateUsd: '2.0000' } })).toEqual({ button: 'Chạy lại trên Vertex', ask: 'Chạy lại lượt tạo này bằng Veo 3.1 trên Vertex (nhận ảnh có người thật) với giá khoảng $2.00?' });
});

test('a clip whose sound BytePlus blocked says so, and can go once to its fal twin without the real-person note', () => {
  const audio = refused('byteplus status: OutputAudioSensitiveContentDetected.PolicyViolation: The request failed because the output audio may be related to copyright restrictions. Request id: 0217');
  const html = renderToStaticMarkup(<JobFailureNote job={audio} isAdmin={false} />);
  expect(html).toContain('Âm thanh tạo ra bị nhà cung cấp chặn vì có thể vi phạm bản quyền. Hãy tắt âm thanh, bỏ yêu cầu về nhạc trong mô tả hoặc chọn mô hình khác rồi chạy lại.');
  expect(html).not.toContain('OutputAudioSensitiveContentDetected');
  const twin = { modelId: 'seedance-2.0-reference', label: 'Seedance 2.0 Reference', provider: 'fal', estimateUsd: '1.8500' };
  expect(canRetry(audio)).toBe(false);
  expect(canRetryOnTwin({ ...audio, twin })).toBe(true);
  expect(twinRetryText({ ...audio, twin })).toEqual({ button: 'Chạy lại trên fal.ai', ask: 'Chạy lại lượt tạo này bằng Seedance 2.0 Reference trên fal.ai với giá khoảng $1.85?' });
});

test('a Vertex billing refusal tells a Member to pick the model again, and an Admin sees the raw error too', () => {
  const error = 'vertex: HTTP 403 {"error":{"code":403,"message":"This API method requires billing to be enabled. Please enable billing on project #cvs-vertex"}}';
  const member = renderToStaticMarkup(<JobFailureNote job={job({ error })} isAdmin={false} />);
  expect(member).toContain('Vertex tạm ngưng do thanh toán Google Cloud');
  expect(member).not.toContain(GENERIC);
  expect(member).not.toContain('requires billing');
  expect(renderToStaticMarkup(<JobFailureNote job={job({ error })} isAdmin />)).toContain('requires billing to be enabled');
  expect(canRetry(job({ error }))).toBe(true);
});

test('a job canceled while queued is not an error: no failure sentence for a Member, none for an Admin either', () => {
  const canceled = job({ error: CANCELED_ERROR });
  expect(isCanceled(canceled)).toBe(true);
  expect(isCanceled(job({ error: 'boom' }))).toBe(false);
  expect(isCanceled(job({ status: 'timed_out', error: CANCELED_ERROR }))).toBe(false);
  expect(renderToStaticMarkup(<JobFailureNote job={canceled} isAdmin={false} />)).toBe('');
  expect(renderToStaticMarkup(<JobFailureNote job={canceled} isAdmin />)).toBe('');
});
