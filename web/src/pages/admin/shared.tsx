import type { Payment } from '@/api/types';
import { EVENT } from '@/event';

export function PageHead({
  kicker,
  title,
  children,
}: {
  kicker?: string;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="admin-head">
      <div>
        <p className="mono-label mono-gold">
          {kicker ?? `${EVENT.name.toUpperCase()} · ${EVENT.date.toUpperCase()}`}
        </p>
        <h1 className="title">{title}</h1>
      </div>
      {children ? <div className="admin-actions">{children}</div> : null}
    </div>
  );
}

export function Filter({
  value,
  options,
  onChange,
  label,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div className="filters" role="group" aria-label={label}>
      {['', ...options].map((o) => (
        <button
          key={o || 'all'}
          type="button"
          aria-pressed={value === o}
          className={`chip${value === o ? ' is-on' : ''}`}
          onClick={() => onChange(o)}
        >
          {o ? o.replaceAll('_', ' ').toLowerCase() : 'all'}
        </button>
      ))}
    </div>
  );
}

export function MethodTag({ payment }: { payment: Payment }) {
  const d = payment.details;
  return d.type === 'CARD' ? (
    <span className="method">
      <span className="method-tag method-card">{d.brand}</span>•••• {d.last4}
    </span>
  ) : (
    <span className="method">
      <span className="method-tag method-qr">{d.scheme}</span>QR
    </span>
  );
}

export function LiveDot() {
  return (
    <span className="live">
      <span className="live-dot" aria-hidden="true" />
      Live · refreshes every 5s
    </span>
  );
}
