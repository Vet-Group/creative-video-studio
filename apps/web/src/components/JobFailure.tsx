// What a job that did not finish says, in the tray and in a History card.
import { CANCELED_ERROR } from '@cvs/core/ledger';
import { useState } from 'react';
import { isBillingDisabled } from '@cvs/core/providers/vertex-billing-disabled';
import type { JobStatus, TrayJob } from '@/lib/api';
import { type FailureReason, providerRefusal, TWIN_REASONS } from '@/lib/job-failure';
import { usd } from '@/lib/run-guard';

/** A job its member canceled while it was queued: stored as failed with a marker, shown as canceled and never as an error. */
export const isCanceled = (job: Pick<TrayJob, 'status' | 'error'>): boolean => job.status === 'failed' && job.error === CANCELED_ERROR;

/** The fields the failure note reads, so a page with its own job shape (the storyboard's scene jobs) can show it without a full tray job. */
export type FailedJob = Pick<TrayJob, 'id' | 'status' | 'error' | 'failureReason' | 'resolution' | 'unbilled'>;

const RETRYABLE: JobStatus[] = ['failed', 'failed_unknown', 'timed_out'];

/** The one manual retry, which sends the same inputs again: not offered once retried, for a retry itself, or when the provider refused the input image. An outage at the provider refused nothing. */
export const canRetry = (job: TrayJob): boolean => RETRYABLE.includes(job.status) && !job.retried && !job.retryOf && (!job.failureReason || job.failureReason === 'provider_down') && !job.seamless;

/** A seamless storyboard video is made again only from its board: History links to it (the job's `batch` is the board's id) instead of a retry or rerun button. */
export const boardHref = (job: Pick<TrayJob, 'seamless' | 'batch'>): string | null => (job.seamless && job.batch ? `/apps/storyboard-video?board=${encodeURIComponent(job.batch)}` : null);

/** A job BytePlus refused for a real person or for its sound can be sent once to another model (POST /api/jobs `onTwin`, lib/model-twins.ts retryTwin). */
export const canRetryOnTwin = (job: TrayJob): boolean => RETRYABLE.includes(job.status) && !job.retried && !job.retryOf && !job.seamless && TWIN_REASONS.includes(job.failureReason as string) && !!job.twin;

/** The retry button's label and the confirmation's question for a twin run, with its price as the run would book it. The twin of a BytePlus row is its fal row, and the
 * two may share a name (0078 dropped the provider suffix), so the text names the provider. */
const PROVIDER_NAME: Record<string, string> = { fal: 'fal.ai', vertex: 'Vertex', openai: 'OpenAI' };
export const twinRetryText = (job: TrayJob) => {
  const on = PROVIDER_NAME[job.twin!.provider] ?? job.twin!.provider;
  return {
    button: `Chạy lại trên ${on}`,
    ask: `Chạy lại lượt tạo này bằng ${job.twin!.label} trên ${on}${job.failureReason === 'real_person' ? ' (nhận ảnh có người thật)' : ''} với giá khoảng ${usd(job.twin!.estimateUsd ?? 0)}?`,
  };
};

// What a Member reads about a job that did not finish; the raw error is for Admins.
const FAILURE_TEXT = (noun: string): Partial<Record<JobStatus, string>> => ({
  failed: `Không tạo được ${noun}. Hãy thử lại, hoặc đổi ảnh hay mô hình.`,
  failed_unknown: `Không rõ ${noun} đã được tạo hay chưa. Hãy thử lại.`,
  timed_out: `Việc tạo ${noun} mất quá nhiều thời gian. Hãy thử lại.`,
});
const REFUSAL_TEXT: Record<FailureReason, string> = {
  real_person: 'Mô hình này không nhận ảnh có người thật. Hãy dùng ảnh chỉ có sản phẩm, hoặc chọn mô hình khác.',
  sensitive_input: 'Ảnh bị nhà cung cấp từ chối vì nội dung nhạy cảm. Hãy đổi ảnh hoặc chọn mô hình khác.',
  output_audio: 'Âm thanh tạo ra bị nhà cung cấp chặn vì có thể vi phạm bản quyền. Hãy tắt âm thanh, bỏ yêu cầu về nhạc trong mô tả hoặc chọn mô hình khác rồi chạy lại.',
  output_safety: 'Google chặn kết quả vì cho rằng có nội dung nhạy cảm. Hãy viết lại mô tả, đổi ảnh hoặc chọn mô hình khác rồi chạy lại.',
  upper_body_image: 'Mô hình không nhận ra trọn nửa thân trên của người trong ảnh. Hãy dùng ảnh thấy rõ từ đầu tới hông rồi chạy lại.',
  upper_body_video: 'Mô hình không nhận ra trọn nửa thân trên của người trong video chuyển động. Hãy dùng video thấy rõ từ đầu tới hông suốt clip rồi chạy lại.',
  provider_down: 'Máy chủ của mô hình này đang gặp sự cố. Hãy thử lại sau ít phút hoặc chọn mô hình khác.',
  motion_short: 'Video chuyển động cần ít nhất 3 giây chuyển động liên tục. Hãy dùng video có đoạn chuyển động dài hơn rồi chạy lại.',
};

// Google closed the billing account behind Vertex; the worker has already moved new jobs off it (docs/ops/vertex-accounts.md).
const VERTEX_BILLING_TEXT = 'Vertex tạm ngưng do thanh toán Google Cloud. Hãy chọn lại mô hình (ứng dụng đã chuyển sang bản fal) rồi chạy lại.';

/** What a report of a failed job needs, on the clipboard (lobehub's error card copy): the job id and status for everyone, the raw error for an Admin only. */
function CopyFailure({ job, isAdmin }: { job: FailedJob; isAdmin: boolean }) {
  const [note, setNote] = useState('');
  const copy = () => {
    const text = [`Lượt tạo ${job.id} · ${job.status}`, isAdmin && job.error].filter(Boolean).join('\n');
    // No clipboard outside a secure context (the LAN address over http): say so rather than do nothing.
    if (!navigator.clipboard) return setNote('Không chép được.');
    void navigator.clipboard.writeText(text).then(
      () => setNote('Đã chép.'),
      () => setNote('Không chép được.'),
    );
  };
  return (
    <p className="job-failure-copy">
      <button type="button" className="notice-link" onClick={copy}>
        Chép thông tin lỗi
      </button>{' '}
      <span aria-live="polite">{note}</span>
    </p>
  );
}

/** The failure sentence for everyone; for an Admin the raw error too, folded under the provider's code when the input image was refused. */
export function JobFailureNote({ job, isAdmin }: { job: FailedJob; isAdmin: boolean }) {
  if (isCanceled(job)) return null;
  const text = job.failureReason ? REFUSAL_TEXT[job.failureReason] : isBillingDisabled(job.error) ? VERTEX_BILLING_TEXT : FAILURE_TEXT(job.resolution ? 'ảnh' : 'clip')[job.status];
  const refusal = job.failureReason ? providerRefusal(job.error) : null;
  return (
    <>
      {text && <p className="error">{text}</p>}
      {text && job.unbilled && <p className="muted">Lượt này không bị tính phí.</p>}
      {text && <CopyFailure job={job} isAdmin={isAdmin} />}
      {isAdmin &&
        job.error &&
        (refusal ? (
          <details className="muted">
            <summary>{refusal.detail}</summary>
            {job.error}
          </details>
        ) : (
          <p className="muted">{job.error}</p>
        ))}
    </>
  );
}
