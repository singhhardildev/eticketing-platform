import { useMutation, useQuery } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '@/api/client';
import type { Order, Payment } from '@/api/types';
import { CardIcon, InfoIcon, LockIcon, QrIcon, ShieldIcon } from '@/components/Icons';
import { ErrorState, Ring, Spinner, Steps, useSecondsLeft } from '@/components/ui';
import { EVENT, tierStyle } from '@/event';
import { luhnValid, money, newIdempotencyKey } from '@/format';

const HOLD_SECONDS = 600;

/**
 * One idempotency key per distinct payment attempt: a double click or a retry after a network error
 * reuses it, while changed details get a new key (the server refuses a reused key with a different body).
 * A refresh is safe too: once a payment exists, the order carries its id and this page shows that payment.
 */
function useAttemptKey() {
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  return (fingerprint: string): string => {
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: newIdempotencyKey() };
    }
    return attempt.current.key;
  };
}

export function CheckoutPage() {
  const { orderId = '' } = useParams();
  const navigate = useNavigate();
  const order = useQuery({ queryKey: ['order', orderId], queryFn: () => api.order(orderId) });
  const methods = useQuery({ queryKey: ['payment-methods'], queryFn: api.paymentMethods });
  const [method, setMethod] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);

  // A payment already started (another tab, a refresh, a QR scan in progress) takes over the page.
  const activePaymentId = paymentId ?? order.data?.paymentId ?? null;
  const payment = useQuery({
    queryKey: ['payment', activePaymentId],
    queryFn: () => api.payment(activePaymentId ?? ''),
    enabled: activePaymentId !== null,
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 1000 : false),
  });

  useEffect(() => {
    if (payment.data?.status === 'SUCCEEDED' || order.data?.status === 'PAID') {
      void navigate(`/orders/${orderId}`, { replace: true });
    }
  }, [payment.data?.status, order.data?.status, navigate, orderId]);

  const holdLeft = useSecondsLeft(order.data?.status === 'PENDING_PAYMENT' ? order.data.expiresAt : null);

  if (order.isPending) return <Spinner label="Loading your order" />;
  if (order.isError) return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;

  const o = order.data;

  const selected = method ?? methods.data?.[0]?.method ?? null;
  const pendingQr = payment.data?.status === 'PENDING' ? payment.data : null;
  // Once a payment has started the seats are locked to it, so the hold no longer runs out.
  const expired =
    !pendingQr && (o.status === 'EXPIRED' || (o.status === 'PENDING_PAYMENT' && holdLeft === 0));

  return (
    <>
      <Steps current={2} />
      <div className="checkout">
        <section className="panel pay-panel">
          <div className="pay-head">
            <div>
              <p className="mono-label">ORDER {o.orderNumber}</p>
              <h1 className="pay-title">
                {pendingQr ? 'Scan to pay ' : 'Pay '}
                {money(o.totalMinor, o.currency)}
              </h1>
            </div>
            {holdLeft !== null && !expired && !pendingQr ? (
              <div className={`hold${holdLeft < 60 ? ' hold-low' : ''}`} data-testid="hold">
                <Ring
                  fraction={holdLeft / HOLD_SECONDS}
                  size={32}
                  stroke={4}
                  tone={holdLeft < 60 ? 'warn' : 'accent'}
                />
                <span>
                  <small>Seats held for</small>
                  <strong>
                    {Math.floor(holdLeft / 60)}:{String(holdLeft % 60).padStart(2, '0')}
                  </strong>
                </span>
              </div>
            ) : null}
            {pendingQr ? (
              <div className="locked-pill">
                <LockIcon size={15} />
                Seats locked to this payment
              </div>
            ) : null}
          </div>

          {expired ? (
            <div className="state state-error" role="alert">
              <strong>Your hold on these tickets has expired.</strong>
              <span>The tickets went back on sale. Start again to pick them.</span>
              <Link className="btn btn-accent" to="/">
                Start again
              </Link>
            </div>
          ) : pendingQr ? (
            <QrWaiting payment={pendingQr} />
          ) : activePaymentId && payment.isPending ? (
            <Spinner label="Checking your payment" />
          ) : (
            <>
              {methods.isPending ? <Spinner label="Loading payment methods" /> : null}
              {methods.isError ? <ErrorState error={methods.error} /> : null}
              {methods.data ? (
                <div className="segmented" role="tablist" aria-label="Payment method">
                  {methods.data.map((m) => (
                    <button
                      key={m.method}
                      type="button"
                      role="tab"
                      aria-selected={selected === m.method}
                      className={`segment${selected === m.method ? ' is-on' : ''}`}
                      onClick={() => setMethod(m.method)}
                    >
                      {m.method === 'CARD' ? <CardIcon size={19} /> : <QrIcon size={19} />}
                      {m.method === 'QR' ? 'QR · UPI / QRIS' : m.method === 'CARD' ? 'Card' : m.displayName}
                    </button>
                  ))}
                </div>
              ) : null}
              {selected === 'CARD' ? (
                <CardForm order={o} onPaid={() => void navigate(`/orders/${o.id}`)} />
              ) : null}
              {selected === 'QR' ? <QrStart order={o} onStarted={setPaymentId} /> : null}
              <ul className="assurances">
                <li>
                  <ShieldIcon size={18} />
                  <span>
                    <strong>Never charged twice.</strong> Double clicks and retries reuse one payment.
                  </span>
                </li>
                <li>
                  <LockIcon size={18} />
                  <span>
                    <strong>Card never stored.</strong> Only the brand and last 4 digits are kept.
                  </span>
                </li>
                <li>
                  <InfoIcon size={18} />
                  <span>
                    <strong>Simulated.</strong> No real card is charged.
                  </span>
                </li>
              </ul>
            </>
          )}
        </section>
        <OrderStub order={o} payment={pendingQr} />
      </div>
    </>
  );
}

function OrderStub({ order, payment }: { order: Order; payment: Payment | null }) {
  return (
    <aside className="stub stub-light order-stub" aria-label="Order summary">
      <div className="order-stub-head">
        <p className="mono-label mono-gold">
          {EVENT.date.toUpperCase()} · {EVENT.time}
        </p>
        <p className="order-stub-event">{EVENT.name}</p>
        <p className="muted-ink">Live in {EVENT.city}</p>
      </div>
      <div className="perforation" aria-hidden="true" />
      <div className="order-stub-body">
        {order.items.map((item) => (
          <div key={item.code} className="line">
            <span className="line-name">
              <span className={`swatch tone-${tierStyle(item.code).tone}`} />
              {item.quantity} × {item.name}
            </span>
            <span className="num">{money(item.lineTotalMinor, order.currency)}</span>
          </div>
        ))}
        <div className="rule" />
        <div className="line line-total">
          <span>Total</span>
          <strong data-testid="checkout-total">{money(order.totalMinor, order.currency)}</strong>
        </div>
        {payment ? (
          <div className="line small">
            <span>Payment</span>
            <code>PENDING · QR {payment.details.type === 'QR' ? payment.details.scheme : ''}</code>
          </div>
        ) : (
          <p className="muted-ink small">
            The amount comes from your order on our server, never from this page.
          </p>
        )}
      </div>
    </aside>
  );
}

function payErrorMessage(error: Error): Error {
  if (error instanceof ApiError && error.code === 'validation_failed') {
    return new ApiError(error.status, error.code, 'Please check the card details.');
  }
  return error;
}

function brandOf(digits: string): string {
  if (/^4/.test(digits)) return 'VISA';
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(digits)) return 'MASTERCARD';
  if (/^3[47]/.test(digits)) return 'AMEX';
  if (/^(6011|65|64[4-9])/.test(digits)) return 'DISCOVER';
  return 'CARD';
}

function CardForm({ order, onPaid }: { order: Order; onPaid: () => void }) {
  const [number, setNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  // Fixed when the form opens; a card that expires while the form is open is still caught by the server.
  const [openedAt] = useState(() => Date.now());

  const digits = number.replace(/\D/g, '');
  const [mm = '', yy = ''] = expiry.split('/');
  const expMonth = Number(mm);
  const expYear = 2000 + Number(yy);
  const expiryValid =
    /^\d{2}\/\d{2}$/.test(expiry) &&
    expMonth >= 1 &&
    expMonth <= 12 &&
    Date.UTC(expYear, expMonth, 1) > openedAt;
  const brand = brandOf(digits);
  const amex = brand === 'AMEX';
  const numberValid = luhnValid(digits);
  const errors = {
    number: numberValid ? null : 'Enter a valid card number',
    expiry: expiryValid ? null : 'Enter a future expiry date (MM/YY)',
    cvc: (amex ? /^\d{4}$/ : /^\d{3}$/).test(cvc)
      ? null
      : amex
        ? 'Enter the 4-digit code'
        : 'Enter the 3-digit code',
    name: name.trim().length >= 2 ? null : 'Enter the name on the card',
  };
  const valid = Object.values(errors).every((e) => e === null);
  const keyFor = useAttemptKey();

  const pay = useMutation({
    mutationFn: () => {
      const details = { number: digits, expMonth, expYear, cvc, holderName: name.trim() };
      return api.pay({ orderId: order.id, method: 'CARD', details }, keyFor(JSON.stringify(details)));
    },
    onSuccess: onPaid,
  });

  const shown = (digits.padEnd(16, '•').match(/.{1,4}/g) ?? []).join(' ');

  return (
    <form
      className="card-pay"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (valid) pay.mutate();
      }}
    >
      <div className="card-row">
        <div className="card-preview" aria-hidden="true">
          <span className="card-ring" />
          <div className="card-top">
            <span className="card-chip" />
            <span className="card-brand">{brand === 'CARD' ? '' : brand}</span>
          </div>
          <div className="card-number">{shown}</div>
          <div className="card-bottom">
            <div>
              <small>CARD HOLDER</small>
              <span>{name.trim().toUpperCase() || 'YOUR NAME'}</span>
            </div>
            <div className="right">
              <small>EXPIRES</small>
              <span className="mono">{expiry || 'MM/YY'}</span>
            </div>
          </div>
        </div>

        <div className="fields">
          <label className="field">
            <span>Card number</span>
            <span className={`input-wrap${numberValid ? ' is-valid' : ''}`}>
              <input
                inputMode="numeric"
                autoComplete="cc-number"
                placeholder="4242 4242 4242 4242"
                value={number}
                className="mono"
                onChange={(e) =>
                  setNumber(
                    e.target.value
                      .replace(/\D/g, '')
                      .slice(0, 19)
                      .replace(/(\d{4})(?=\d)/g, '$1 '),
                  )
                }
                aria-invalid={touched && errors.number !== null}
              />
              {numberValid ? (
                <span className="valid-tag">
                  <CheckGlyph /> Valid
                </span>
              ) : null}
            </span>
            {touched && errors.number ? <small className="field-error">{errors.number}</small> : null}
          </label>
          <div className="field-pair">
            <label className="field">
              <span>Expiry</span>
              <input
                inputMode="numeric"
                autoComplete="cc-exp"
                placeholder="MM/YY"
                value={expiry}
                className="mono"
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setExpiry(v.length > 2 ? `${v.slice(0, 2)}/${v.slice(2)}` : v);
                }}
                aria-invalid={touched && errors.expiry !== null}
              />
              {touched && errors.expiry ? <small className="field-error">{errors.expiry}</small> : null}
            </label>
            <label className="field">
              <span>CVC</span>
              <input
                inputMode="numeric"
                autoComplete="cc-csc"
                placeholder={amex ? '1234' : '123'}
                value={cvc}
                className="mono"
                onChange={(e) => setCvc(e.target.value.replace(/\D/g, '').slice(0, 4))}
                aria-invalid={touched && errors.cvc !== null}
              />
              {touched && errors.cvc ? <small className="field-error">{errors.cvc}</small> : null}
            </label>
          </div>
          <label className="field">
            <span>Name on card</span>
            <input
              autoComplete="cc-name"
              placeholder="Jane Doe"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={touched && errors.name !== null}
            />
            {touched && errors.name ? <small className="field-error">{errors.name}</small> : null}
          </label>
        </div>
      </div>
      <p className="hint">
        Test card <code>4242 4242 4242 4242</code>, any future expiry, any 3 digits. Any valid card number
        succeeds.
      </p>
      {pay.isError ? <ErrorState error={payErrorMessage(pay.error)} /> : null}
      <button type="submit" className="btn btn-accent btn-block btn-lg" disabled={pay.isPending}>
        <LockIcon size={18} />
        {pay.isPending ? 'Paying…' : `Pay ${money(order.totalMinor, order.currency)}`}
      </button>
    </form>
  );
}

function CheckGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      aria-hidden="true"
    >
      <path d="M5 12l4 4L19 7" />
    </svg>
  );
}

function QrStart({ order, onStarted }: { order: Order; onStarted: (paymentId: string) => void }) {
  const [scheme, setScheme] = useState<'UPI' | 'QRIS'>('UPI');
  const keyFor = useAttemptKey();
  const start = useMutation({
    mutationFn: () => api.pay({ orderId: order.id, method: 'QR', details: { scheme } }, keyFor(scheme)),
    onSuccess: (payment) => onStarted(payment.id),
  });
  return (
    <div className="qr-start">
      <fieldset className="scheme-pick">
        <legend>QR standard</legend>
        {(['UPI', 'QRIS'] as const).map((s) => (
          <label key={s} className={`scheme${scheme === s ? ' is-on' : ''}`}>
            <input
              type="radio"
              name="scheme"
              value={s}
              checked={scheme === s}
              onChange={() => setScheme(s)}
            />
            {s}
          </label>
        ))}
      </fieldset>
      <p className="hint">
        Scan with any banking or wallet app. In this demo the scan completes by itself after 8 seconds.
      </p>
      {start.isError ? <ErrorState error={start.error} /> : null}
      <button
        type="button"
        className="btn btn-accent btn-block btn-lg"
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        <QrIcon size={18} />
        {start.isPending
          ? 'Creating QR code…'
          : `Show QR code for ${money(order.totalMinor, order.currency)}`}
      </button>
    </div>
  );
}

function QrWaiting({ payment }: { payment: Payment }) {
  const left = useSecondsLeft(payment.settlesAt);
  const payload = payment.details.type === 'QR' ? payment.details.payload : '';
  const total = payment.settlesAt
    ? Math.max(
        1,
        Math.round((new Date(payment.settlesAt).getTime() - new Date(payment.createdAt).getTime()) / 1000),
      )
    : 8;
  return (
    <div className="qr-wait">
      <div className="qr-code" data-testid="qr-code">
        <QRCodeSVG value={payload} size={220} marginSize={0} title="Payment QR code" />
      </div>
      <div className="qr-side">
        <div className="qr-status" role="status" data-testid="qr-status">
          <Ring
            fraction={(left ?? 0) / total}
            size={72}
            stroke={6}
            label={left !== null && left > 0 ? `${left}s` : '…'}
          />
          <div>
            <strong>{left !== null && left > 0 ? 'Waiting for your scan' : 'Confirming payment'}</strong>
            <span>Keep this page open. We move on as soon as the payment confirms.</span>
          </div>
        </div>
        <ol className="qr-steps">
          <li>
            <span>1</span>Open your banking or wallet app
          </li>
          <li>
            <span>2</span>Scan the code and check the amount, {money(payment.amountMinor, payment.currency)}
          </li>
          <li>
            <span>3</span>Approve, and your e-tickets appear here
          </li>
        </ol>
        <p className="demo-note">
          Demo: the scan completes by itself {total} seconds after the code is shown.
        </p>
      </div>
    </div>
  );
}
