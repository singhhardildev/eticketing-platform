import { z } from 'zod';
import { type ServiceCredentials, signedFetch } from './signed-fetch.js';

export const ticketOrderSchema = z.object({
  id: z.uuid(),
  orderNumber: z.string(),
  status: z.enum(['PENDING_PAYMENT', 'PAYMENT_IN_PROGRESS', 'PAID', 'EXPIRED']),
  totalMinor: z.number().int().positive(),
  currency: z.string().length(3),
  items: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      quantity: z.number().int().positive(),
      unitPriceMinor: z.number().int().positive(),
      lineTotalMinor: z.number().int().positive(),
    }),
  ),
  paymentId: z.uuid().nullable(),
  expiresAt: z.string(),
});

export type TicketOrder = z.infer<typeof ticketOrderSchema>;

export class TicketClient {
  constructor(private readonly creds: ServiceCredentials) {}

  getOrder(orderId: string, requestId?: string): Promise<TicketOrder> {
    return signedFetch(
      'ticket-service',
      this.creds,
      'GET',
      `/internal/orders/${orderId}`,
      ticketOrderSchema,
      {
        requestId,
      },
    );
  }

  beginPayment(orderId: string, paymentId: string, requestId?: string): Promise<TicketOrder> {
    return signedFetch(
      'ticket-service',
      this.creds,
      'POST',
      `/internal/orders/${orderId}/begin-payment`,
      ticketOrderSchema,
      { body: JSON.stringify({ paymentId }), requestId },
    );
  }

  confirm(orderId: string, body: string): Promise<TicketOrder> {
    return signedFetch(
      'ticket-service',
      this.creds,
      'POST',
      `/internal/orders/${orderId}/confirm`,
      ticketOrderSchema,
      { body },
    );
  }
}
