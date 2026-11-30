import { describe, expect, it } from 'vitest';
import { qcView } from './qc';

const at = Date.parse('2026-12-01T10:00:00Z');
const job = (qc: object | null, o: { status?: string; feature?: string } = {}) => ({ status: o.status ?? 'succeeded', feature: o.feature ?? 'listing_set', qc: qc as never });

describe('qcView', () => {
  it('is null for a job not checked or not succeeded', () => {
    expect(qcView(job(null), at)).toBeNull();
    expect(qcView(job({ status: 'pending', pendingAt: '2026-12-01T09:59:00Z' }, { status: 'running' }), at)).toBeNull();
    expect(qcView(job({ status: 'flagged', pendingAt: '2026-12-01T09:00:00Z', reasons: ['deformed'] }, { status: 'failed' }), at)).toBeNull();
  });

  it('reads a pending check as an error once it is over 10 minutes old', () => {
    expect(qcView(job({ status: 'pending', pendingAt: '2026-12-01T09:51:00Z' }), at)).toEqual({ status: 'pending', reasons: [] });
    expect(qcView(job({ status: 'pending', pendingAt: '2026-12-01T09:49:00Z' }), at)).toEqual({ status: 'error', reasons: [] });
  });

  it('gives a flag its reasons as Fail labels and never the model notes', () => {
    const v = qcView(job({ status: 'flagged', pendingAt: '2026-12-01T09:59:00Z', reasons: ['print_changed', 'off_colour', 'print_changed'], issues: [{ type: 'print', note: 'logo gone' }] }), at);
    expect(v).toEqual({ status: 'flagged', reasons: ['In, chữ hoặc logo bị méo hoặc thay đổi', 'Sai màu'] });
    expect(JSON.stringify(v)).not.toContain('logo gone');
    expect(qcView(job({ status: 'ok', pendingAt: '2026-12-01T09:59:00Z', issues: [{ type: 'color', note: 'x' }] }), at)).toEqual({ status: 'ok', reasons: [] });
  });

  it("says a recolor missed the picked colour rather than 'wrong colour'", () => {
    expect(qcView(job({ status: 'flagged', pendingAt: '2026-12-01T09:59:00Z', reasons: ['off_colour'] }, { feature: 'product_recolor' }), at)?.reasons).toEqual(['Màu không đúng màu đã chọn']);
  });
});
