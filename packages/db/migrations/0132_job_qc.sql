-- The product check of an image result (packages/core/src/qc.ts, apps/worker/src/qc.ts): the worker writes { status: 'pending', pendingAt } before it settles a
-- checked job, then ok, flagged (with FAULTS reasons) or error. Null means the job was not checked.
ALTER TABLE "jobs" ADD COLUMN "qc" jsonb;
