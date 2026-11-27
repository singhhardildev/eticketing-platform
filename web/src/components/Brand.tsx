import { Link } from 'react-router';
import { TicketIcon } from './Icons';

export function Brand({ to = '/', label = 'e‑ticketing' }: { to?: string; label?: string }) {
  return (
    <Link to={to} className="brand" aria-label={`${label}, home`}>
      <span className="brand-mark">
        <TicketIcon size={19} />
      </span>
      <span className="brand-word">{label}</span>
    </Link>
  );
}
