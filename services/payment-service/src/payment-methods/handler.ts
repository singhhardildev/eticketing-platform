import type { z } from 'zod';
import type { PaymentDetails } from '../db/schema.js';
import type { JsonObject } from '../json.js';

/** Everything a payment method needs to know about the charge. The amount always comes from the order. */
export type PaymentContext = {
  paymentId: string;
  orderId: string;
  orderNumber: string;
  amountMinor: number;
  currency: string;
  now: Date;
};

export type InitiateResult =
  | { kind: 'succeeded'; details: PaymentDetails }
  | { kind: 'pending'; details: PaymentDetails; settlesAt: Date };

/**
 * The extension point for payment methods. Adding Wallet, Bank Transfer or Crypto means writing one
 * subclass and registering it; the API schema, Swagger docs, checkout tabs and the rest of the
 * payment flow pick it up from the registry automatically.
 */
export abstract class PaymentMethodHandler<S extends z.ZodType<JsonObject> = z.ZodType<JsonObject>> {
  /** Value of `method` in the API, e.g. "CARD". */
  abstract readonly method: string;
  /** Label shown at checkout. */
  abstract readonly displayName: string;
  /** Validates the method-specific `details` object of a payment request. */
  abstract readonly detailsSchema: S;

  protected abstract start(details: z.output<S>, ctx: PaymentContext): InitiateResult;

  initiate(details: z.input<S>, ctx: PaymentContext): InitiateResult {
    // Parse again here so a handler can never run on input its own schema did not accept.
    return this.start(this.detailsSchema.parse(details), ctx);
  }
}
