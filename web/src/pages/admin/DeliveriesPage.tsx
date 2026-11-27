import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/api/client';
import { Empty, ErrorState, Pagination, Spinner, StatusBadge } from '@/components/ui';
import { dateTime, shortId } from '@/format';
import { Filter, LiveDot, PageHead } from './shared';

const TOPIC_LABEL: Record<string, string> = {
  'ledger.post_entry': 'Post journal entry',
  'ticket.confirm_order': 'Confirm order, issue tickets',
};

export function DeliveriesPage() {
  const [page, setPage] = useState(1);
  const [state, setState] = useState('');
  const q = useQuery({
    queryKey: ['admin', 'outbox', page, state],
    queryFn: () => api.admin.outbox(page, state || undefined),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  return (
    <>
      <PageHead title="Deliveries">
        <LiveDot />
      </PageHead>
      <p className="muted intro">
        Every successful payment queues two follow-ups in the payment service&apos;s outbox, written in the
        same transaction as the payment. They are retried with backoff until delivered; a request the receiver
        rejects is dead-lettered here instead of being lost.
      </p>
      <section className="card card-flush">
        <div className="card-bar">
          <h2>Outbox</h2>
          <Filter
            label="Filter deliveries by state"
            value={state}
            options={['PENDING', 'DELIVERED', 'DEAD']}
            onChange={(v) => {
              setState(v);
              setPage(1);
            }}
          />
        </div>
        {q.isPending ? <Spinner /> : null}
        {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        {q.data && q.data.items.length === 0 ? <Empty>Nothing here.</Empty> : null}
        {q.data && q.data.items.length > 0 ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Follow-up</th>
                    <th>Payment</th>
                    <th>State</th>
                    <th className="num">Attempts</th>
                    <th>Delivered</th>
                    <th>Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.items.map((m) => (
                    <tr key={m.id}>
                      <td className="nowrap">{dateTime(m.createdAt)}</td>
                      <td>
                        {TOPIC_LABEL[m.topic] ?? m.topic}
                        <div className="muted small mono">{m.topic}</div>
                      </td>
                      <td className="mono" title={m.paymentId}>
                        {shortId(m.paymentId)}
                      </td>
                      <td>
                        <StatusBadge status={m.state} />
                      </td>
                      <td className="num">{m.attempts}</td>
                      <td className="nowrap">{dateTime(m.deliveredAt)}</td>
                      <td className="error-cell">{m.lastError ?? '—'}</td>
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
