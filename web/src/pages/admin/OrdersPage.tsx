import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/api/client';
import { Empty, ErrorState, Pagination, Spinner, StatusBadge } from '@/components/ui';
import { dateTime, money } from '@/format';
import { Filter, LiveDot, PageHead } from './shared';

export function OrdersPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['admin', 'orders', page, status],
    queryFn: () => api.admin.orders(page, status || undefined),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  return (
    <>
      <PageHead title="Orders">
        <LiveDot />
      </PageHead>
      <section className="card card-flush">
        <div className="card-bar">
          <h2>All orders</h2>
          <Filter
            label="Filter orders by status"
            value={status}
            options={['PAID', 'PENDING_PAYMENT', 'PAYMENT_IN_PROGRESS', 'EXPIRED']}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
          />
        </div>
        {q.isPending ? <Spinner /> : null}
        {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        {q.data && q.data.items.length === 0 ? <Empty>No orders match.</Empty> : null}
        {q.data && q.data.items.length > 0 ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Order</th>
                    <th>Items</th>
                    <th className="num">Total</th>
                    <th>Status</th>
                    <th className="num">Tickets</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.items.map((o) => (
                    <tr key={o.id}>
                      <td className="nowrap">{dateTime(o.createdAt)}</td>
                      <td className="mono">{o.orderNumber}</td>
                      <td>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</td>
                      <td className="num strong">{money(o.totalMinor, o.currency)}</td>
                      <td>
                        <StatusBadge status={o.status} />
                      </td>
                      <td className="num">{o.tickets.length || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-foot">
              <Pagination
                page={q.data.page}
                pageSize={q.data.pageSize}
                total={q.data.total}
                onPage={setPage}
              />
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}
