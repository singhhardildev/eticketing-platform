import { z } from 'zod';
import { type InitiateResult, type PaymentContext, PaymentMethodHandler } from './handler.js';

export const qrDetailsSchema = z.object({
  scheme: z.enum(['UPI', 'QRIS']).default('UPI').describe('Which QR standard to render.'),
});

export function formatAmount(amountMinor: number): string {
  return (amountMinor / 100).toFixed(2);
}

/**
 * QR payments (UPI / QRIS). Simulated: the payment is created PENDING and settles a fixed number of
 * seconds later (8 by default). Settlement is driven by a database timestamp, not an in-memory timer,
 * so a restart during those seconds loses nothing.
 */
export class QrHandler extends PaymentMethodHandler<typeof qrDetailsSchema> {
  readonly method = 'QR';
  readonly displayName = 'QR scan (UPI / QRIS)';
  readonly detailsSchema = qrDetailsSchema;

  constructor(
    private readonly settleSeconds: number,
    private readonly payee: string,
  ) {
    super();
  }

  protected start(input: z.output<typeof qrDetailsSchema>, ctx: PaymentContext): InitiateResult {
    const amount = formatAmount(ctx.amountMinor);
    const payload =
      input.scheme === 'UPI'
        ? `upi://pay?${new URLSearchParams({
            pa: this.payee,
            pn: 'E-Ticketing Demo',
            am: amount,
            cu: ctx.currency,
            tr: ctx.orderNumber,
            tn: `Order ${ctx.orderNumber}`,
          }).toString()}`
        : `QRIS:${this.payee}:${ctx.orderNumber}:${amount}:${ctx.currency}`;
    return {
      kind: 'pending',
      details: { type: 'QR', scheme: input.scheme, payload },
      settlesAt: new Date(ctx.now.getTime() + this.settleSeconds * 1000),
    };
  }
}
