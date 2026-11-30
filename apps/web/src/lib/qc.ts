// What a page and the MCP job_get read of a job's product check (jobs.qc, apps/worker/src/qc.ts): its state and the reasons in the words of a Fail verdict.
import type { JobQc } from '@cvs/core/qc';
import { FAULTS } from './faults';

export interface QcView {
  status: JobQc['status'];
  /** Why it was flagged, as FAULTS labels (empty unless flagged); the model's own notes never leave the database. */
  reasons: string[];
}

/** A check still pending this long after it was asked for was lost (a worker stop or a lost send): it reads as an error, which shows nothing. */
export const QC_STALE_MS = 10 * 60_000;

/** A recolor's colour issue is the result missing the picked colour, not a colour that drifted. */
const RECOLOR_COLOUR = 'Màu không đúng màu đã chọn';

export const QC_FLAG_TITLE = 'Sản phẩm có thể đã bị đổi';

/** The one line the full-screen viewer shows over a flagged result, else null. */
export const qcNote = (qc: QcView | null | undefined): string | null => (qc?.status === 'flagged' ? [QC_FLAG_TITLE, ...qc.reasons].join(' · ') : null);

/** The check of a succeeded job as a page shows it, else null (not checked, or the job did not succeed). */
export function qcView(job: { status: string; feature: string; qc: JobQc | null }, now = Date.now()): QcView | null {
  const qc = job.qc;
  if (job.status !== 'succeeded' || !qc) return null;
  if (qc.status === 'pending') return { status: now - Date.parse(qc.pendingAt) > QC_STALE_MS ? 'error' : 'pending', reasons: [] };
  if (qc.status !== 'flagged') return { status: qc.status, reasons: [] };
  const label = (id: string) => (id === 'off_colour' && job.feature === 'product_recolor' ? RECOLOR_COLOUR : FAULTS.find((f) => f.id === id)?.label);
  return { status: 'flagged', reasons: [...new Set((qc.reasons ?? []).map(label).filter((l) => l !== undefined))] };
}
