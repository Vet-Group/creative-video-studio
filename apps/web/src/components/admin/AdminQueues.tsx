'use client';
import { LoadError } from '@/components/LoadError';
import { useFetch } from '@/lib/admin-ui';
import { Empty, PageHead } from './PageHead';

export interface QueueRow {
  name: string;
  queued: number;
  ready: number;
  deferred: number;
  active: number;
  failed: number;
  total: number;
  paused: boolean;
}

/** One row per pg-boss queue: what waits, what runs and what is stored. Read-only; the worker is the only consumer. */
export function QueueTable({ queues }: { queues: QueueRow[] }) {
  if (queues.length === 0) return <Empty title="Chưa có hàng đợi nào" />;
  return (
    <div className="table-wrap" role="region" aria-label="Bảng hàng đợi" tabIndex={0}>
      <table className="jobs">
        <thead>
          <tr>
            <th scope="col">Hàng đợi</th>
            <th scope="col">Đang chờ</th>
            <th scope="col">Sẵn sàng chạy</th>
            <th scope="col">Hẹn giờ</th>
            <th scope="col">Đang chạy</th>
            <th scope="col">Lỗi gần đây</th>
            <th scope="col">Tổng</th>
          </tr>
        </thead>
        <tbody>
          {queues.map((q) => (
            <tr key={q.name}>
              <td>
                {q.name}
                {q.paused && ' (đang tạm dừng)'}
              </td>
              <td>{q.queued}</td>
              <td>{q.ready}</td>
              <td>{q.deferred}</td>
              <td>{q.active}</td>
              <td>{q.failed}</td>
              <td>{q.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminQueues() {
  const { data, failed, reload } = useFetch<{ queues: QueueRow[] }>('/api/admin/queues');
  return (
    <section aria-labelledby="queues-title">
      <PageHead id="queues-title" title="Hàng đợi" lead="Số job trong từng hàng đợi của worker, chỉ để xem. Số liệu do worker cập nhật khoảng mỗi phút; bấm Làm mới để đọc lại.">
        <button type="button" className="button" onClick={reload}>
          Làm mới
        </button>
      </PageHead>
      {!data ? failed ? <LoadError text="Không tải được hàng đợi." onRetry={reload} /> : <p role="status">Đang tải...</p> : <QueueTable queues={data.queues} />}
    </section>
  );
}
