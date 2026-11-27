import { z } from 'zod';
import type { PaymentMethodHandler } from './handler.js';

/** The set of payment methods this deployment accepts. */
export class PaymentMethodRegistry {
  private readonly handlers = new Map<string, PaymentMethodHandler>();

  constructor(handlers: PaymentMethodHandler[]) {
    for (const handler of handlers) {
      if (this.handlers.has(handler.method)) {
        throw new Error(`Payment method ${handler.method} is registered twice`);
      }
      this.handlers.set(handler.method, handler);
    }
    if (this.handlers.size === 0) {
      throw new Error('At least one payment method must be registered');
    }
  }

  get(method: string): PaymentMethodHandler | undefined {
    return this.handlers.get(method);
  }

  list(): PaymentMethodHandler[] {
    return [...this.handlers.values()];
  }

  /**
   * Request body schema built from the registered handlers: `method` picks the handler and `details`
   * is validated by that handler's own schema. Swagger shows one variant per method.
   */
  requestSchema() {
    const variants = this.list().map((handler) =>
      z.object({
        orderId: z.uuid(),
        method: z.literal(handler.method),
        details: handler.detailsSchema,
      }),
    );
    const [first, ...rest] = variants;
    if (!first) throw new Error('No payment methods registered');
    return z.discriminatedUnion('method', [first, ...rest]);
  }
}
