import { useQuery } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { Link, useParams } from 'react-router';
import { api } from '@/api/client';
import { CheckIcon } from '@/components/Icons';
import { CopyButton, ErrorState, Spinner, Steps } from '@/components/ui';
import { EVENT, tierStyle } from '@/event';
import { dateTime, money } from '@/format';

export function SuccessPage() {
  const { orderId = '' } = useParams();
  // Tickets are issued a moment after the payment (through the outbox), so poll until the order is PAID.
  const order = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.order(orderId),
    refetchInterval: (q) => (q.state.data && q.state.data.status !== 'PAID' ? 1000 : false),
  });
  const paymentId = order.data?.paymentId ?? null;
  const payment = useQuery({
    queryKey: ['payment', paymentId],
    queryFn: () => api.payment(paymentId ?? ''),
    enabled: paymentId !== null,
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 1000 : false),
  });

  if (order.isPending) return <Spinner label="Loading your order" />;
  if (order.isError) return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;

  const o = order.data;
  const p = payment.data;
  const paid = p?.status === 'SUCCEEDED';

  if (!o.paymentId) {
    return (
      <section className="narrow">
        <h1 className="title">No payment yet</h1>
        <p className="lede">This order has not been paid.</p>
        <Link className="btn btn-accent" to={`/checkout/${o.id}`}>
          Go to checkout
        </Link>
      </section>
    );
  }

  const count = o.items.reduce((s, i) => s + i.quantity, 0);

  return (
    <>
      <Steps current={paid && o.status === 'PAID' ? 4 : 3} />
      <section className="done-head">
        <div>
          <p className={`done-kicker${paid ? '' : ' is-wait'}`}>
            <span className="done-check">
              {paid ? <CheckIcon size={20} /> : <span className="spinner" />}
            </span>
            {paid ? 'PAYMENT SUCCESSFUL' : 'CONFIRMING PAYMENT'}
          </p>
          <h1 className="display display-md">{paid ? "You're in." : 'Almost there…'}</h1>
          <p className="lede">
            {count} ticket{count === 1 ? '' : 's'} for {EVENT.name}, {EVENT.date}. Show the QR code at the
            gate.
          </p>
        </div>
        <Link className="btn btn-ghost" to="/">
          Buy more tickets
        </Link>
      </section>

      <section className="panel receipt" aria-label="Payment receipt" data-testid="receipt">
        {p && paid ? (
          <>
            <div className="receipt-cell">
              <span className="receipt-label">TRANSACTION ID</span>
              <span className="receipt-value">
                <code title={p.transactionId ?? ''}>{p.transactionId}</code>
                <CopyButton value={p.transactionId ?? ''} label="transaction ID" />
              </span>
            </div>
            <div className="receipt-cell">
              <span className="receipt-label">PAYMENT REFERENCE</span>
              <span className="receipt-value">
                <code className="accent-text">{p.paymentReference}</code>
                <CopyButton value={p.paymentReference ?? ''} label="payment reference" />
              </span>
            </div>
            <div className="receipt-cell">
              <span className="receipt-label">PAID AT</span>
              <code data-testid="paid-at">{dateTime(p.succeededAt)}</code>
            </div>
            <div className="receipt-cell">
              <span className="receipt-label">AMOUNT</span>
              <span className="receipt-amount">
                <strong>{money(p.amountMinor, p.currency)}</strong>
                <span className="muted">
                  {p.details.type === 'CARD'
                    ? `${p.details.brand} •••• ${p.details.last4}`
                    : `${p.details.scheme} QR`}
                </span>
              </span>
            </div>
          </>
        ) : (
          <Spinner label="Waiting for confirmation" />
        )}
      </section>

      <section aria-labelledby="tickets-heading" className="tickets-section">
        <div className="section-head">
          <h2 id="tickets-heading">Your e-tickets</h2>
          {o.paidAt ? <span className="muted">Issued {dateTime(o.paidAt)} · one code per person</span> : null}
        </div>
        {o.status !== 'PAID' ? (
          <Spinner label="Issuing your tickets" />
        ) : (
          <ul className="etickets" data-testid="tickets">
            {o.tickets.map((t, i) => {
              const style = tierStyle(t.ticketType);
              const name = o.items.find((item) => item.code === t.ticketType)?.name ?? t.ticketType;
              return (
                <li key={t.code} className={`eticket tone-${style.tone}`}>
                  <div className="eticket-band" />
                  <div className="eticket-main">
                    <div>
                      <p className="mono-label">
                        ADMIT ONE · {i + 1} OF {o.tickets.length}
                      </p>
                      <p className="eticket-tier">{name}</p>
                      <p className="muted-ink">{style.entry}</p>
                    </div>
                    <div>
                      <p className="eticket-event">{EVENT.name}</p>
                      <p className="muted-ink small">
                        {EVENT.date} · {EVENT.time} · {EVENT.city}
                      </p>
                    </div>
                  </div>
                  <div className="eticket-perf" aria-hidden="true" />
                  <div className="eticket-qr">
                    <QRCodeSVG value={t.code} size={104} marginSize={1} title={`Ticket ${t.code}`} />
                    <code>{t.code}</code>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
