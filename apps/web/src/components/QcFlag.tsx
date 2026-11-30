// The product check on a result card (lib/qc.ts): a flag with its reasons and, for the creator, the redo button the card passes in; a muted line while it runs.
import type { ReactNode } from 'react';
import { QC_FLAG_TITLE, type QcView } from '@/lib/qc';

export function QcFlag({ qc, children }: { qc: QcView | null | undefined; children?: ReactNode }) {
  if (qc?.status === 'pending') return <p className="muted qc-pending">Đang kiểm sản phẩm…</p>;
  if (qc?.status !== 'flagged') return null;
  return (
    <div className="warn qc-flag">
      <p>
        <strong>{QC_FLAG_TITLE}</strong>
      </p>
      {qc.reasons.length > 0 && (
        <ul>
          {qc.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {children}
    </div>
  );
}
