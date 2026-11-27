const formatters = new Map<string, Intl.NumberFormat>();

/** Minor units (fils) to a display amount: 70000 AED -> "AED 700.00". */
export function money(amountMinor: number, currency = 'AED'): string {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat('en-AE', { style: 'currency', currency, currencyDisplay: 'code' });
    formatters.set(currency, f);
  }
  return f.format(amountMinor / 100);
}

export function dateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function shortId(id: string): string {
  return id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/** Luhn check mirrored from the payment service, used only for instant form feedback. */
export function luhnValid(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
