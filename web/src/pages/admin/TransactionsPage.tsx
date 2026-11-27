import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/api/client';
import { CheckIcon } from '@/components/Icons';
import { Empty, ErrorState, Pagination, Spinner, StatusBadge } from '@/components/ui';
import { tierStyle } from '@/event';
import { dateTime, money, shortId } from '@/format';
import { Filter, LiveDot, MethodTag, PageHead } from './shared';

const LIVE = 5000;

export function TransactionsPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const tx = useQuery({
    queryKey: ['admin', 'transactions', page, status],
    queryFn: () => api.admin.transactions(page, status || undefined),
    placeholderData: keepPreviousData,
    refetchInterval: LIVE,
  });
  const trial = useQuery({
    queryKey: ['admin', 'trial'],
    queryFn: api.admin.trialBalance,
    refetchInterval: LIVE,
  });
  const stock = useQuery({
    queryKey: ['admin', 'availability'],
    queryFn: api.admin.availability,
    refetchInterval: LIVE,
  });
  const all = useQuery({
    queryKey: ['admin', 'transactions-total'],
    queryFn: () => api.admin.transactions(1),
    refetchInterval: LIVE,
  });
  const delivered = useQuery({
    queryKey: ['admin', 'outbox-total', 'DELIVERED'],
    queryFn: () => api.admin.outbox(1, 'DELIVERED'),
    refetchInterval: LIVE,
  });
  const pending = useQuery({
    queryKey: ['admin', 'outbox-total', 'PENDING'],
    queryFn: () => api.admin.outbox(1, 'PENDING'),
    refetchInterval: LIVE,
  });
  const dead = useQuery({
    queryKey: ['admin', 'outbox-total', 'DEAD'],
    queryFn: () => api.admin.outbox(1, 'DEAD'),
    refetchInterval: LIVE,
  });

  const sold = stock.data?.reduce((s, t) => s + t.sold, 0) ?? 0;
  const held = stock.data?.reduce((s, t) => s + t.reserved, 0) ?? 0;
  const quota = stock.data?.reduce((s, t) => s + t.quota, 0) ?? 0;

  return (
    <>
      <PageHead title="Transactions">
        <LiveDot />
      </PageHead>

      <div className="kpis">
        <div className="kpi">
          <span className="kpi-label">REVENUE</span>
          <strong>{trial.data ? money(trial.data.totalCreditsMinor) : '—'}</strong>
          <span className="kpi-sub">
            {all.data ? `${all.data.total} payment${all.data.total === 1 ? '' : 's'}` : ' '}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">TICKETS SOLD</span>
          <strong>
            {sold} <small>/ {quota}</small>
          </strong>
          <span className="kpi-sub">{held} held by open orders</span>
        </div>
        <div className={`kpi${trial.data && !trial.data.balanced ? ' kpi-bad' : ''}`}>
          <span className="kpi-label">TRIAL BALANCE</span>
          <strong className={trial.data?.balanced ? 'ok' : 'bad'}>
            {trial.data ? (
              trial.data.balanced ? (
                <>
                  <CheckIcon size={22} /> Balanced
                </>
              ) : (
                'Not balanced'
              )
            ) : (
              '—'
            )}
          </strong>
          <span className="kpi-sub">
            {trial.data ? `Debits = credits = ${money(trial.data.totalDebitsMinor)}` : ' '}
          </span>
        </div>
        <div className={`kpi${dead.data && dead.data.total > 0 ? ' kpi-bad' : ''}`}>
          <span className="kpi-label">DELIVERIES</span>
          <strong>
            {delivered.data?.total ?? '—'} <small>delivered</small>
          </strong>
          <span className="kpi-sub">
            {pending.data?.total ?? 0} retrying · {dead.data?.total ?? 0} dead-lettered
          </span>
        </div>
      </div>

      {stock.data ? (
        <section className="card stock-strip" aria-label="Stock by tier">
          {stock.data.map((t) => (
            <div key={t.code} className={`stock-item tone-${tierStyle(t.code).tone}`}>
              <div className="stock-item-head">
                <span className="tier-dot-name">
                  <span className="swatch" />
                  {t.name}
                </span>
                <span className="muted">{t.available} available</span>
              </div>
              <div className="bar">
                <span className="bar-sold" style={{ width: `${(t.sold / Math.max(1, t.quota)) * 100}%` }} />
                <span
                  className="bar-held"
                  style={{ width: `${(t.reserved / Math.max(1, t.quota)) * 100}%` }}
                />
              </div>
              <div className="stock-item-nums">
                <span>
                  <strong>{t.sold}</strong> sold
                </span>
                <span>
                  <strong>{t.reserved}</strong> held
                </span>
                <span>
                  <strong>{t.quota}</strong> quota
                </span>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <section className="card card-flush">
        <div className="card-bar">
          <h2>Payments</h2>
          <Filter
            label="Filter payments by status"
            value={status}
            options={['SUCCEEDED', 'PENDING']}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
          />
        </div>
        {tx.isPending ? <Spinner /> : null}
        {tx.isError ? <ErrorState error={tx.error} onRetry={() => void tx.refetch()} /> : null}
        {tx.data && tx.data.items.length === 0 ? (
          <Empty>No payments yet. Buy a ticket to see one here.</Empty>
        ) : null}
        {tx.data && tx.data.items.length > 0 ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Order</th>
                    <th>Method</th>
                    <th className="num">Amount</th>
                    <th>Status</th>
                    <th>Transaction</th>
                    <th>Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {tx.data.items.map((p) => (
                    <tr key={p.id}>
                      <td className="nowrap">{dateTime(p.succeededAt ?? p.createdAt)}</td>
                      <td className="mono">{p.orderNumber}</td>
                      <td>
                        <MethodTag payment={p} />
                      </td>
                      <td className="num strong">{money(p.amountMinor, p.currency)}</td>
                      <td>
                        <StatusBadge status={p.status} />
                      </td>
                      <td className="mono" title={p.transactionId ?? ''}>
                        {p.transactionId ? shortId(p.transactionId) : '—'}
                      </td>
                      <td className="mono">{p.paymentReference ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-foot">
              <Pagination
                page={tx.data.page}
                pageSize={tx.data.pageSize}
                total={tx.data.total}
                onPage={setPage}
              />
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}
