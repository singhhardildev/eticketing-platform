import { z } from 'zod';
import type { Tx } from '../db/client.js';
import { outbox, type PaymentRow } from '../db/schema.js';
import { newId } from './ids.js';

export const ledgerPayloadSchema = z.object({
  sourceRef: z.uuid(),
  transactionId: z.uuid(),
  orderId: z.uuid(),
  orderNumber: z.string(),
  paymentReference: z.string(),
  method: z.string(),
  occurredAt: z.string(),
  currency: z.string(),
  amountMinor: z.number().int().positive(),
  lines: z.array(
    z.object({
      ticketCode: z.string(),
      quantity: z.number().int(),
      amountMinor: z.number().int().positive(),
    }),
  ),
});

export const confirmPayloadSchema = z.object({
  orderId: z.uuid(),
  paymentId: z.uuid(),
  transactionId: z.uuid(),
  paidAt: z.string(),
});

/**
 * Writes the two follow-up calls for a successful payment into the outbox, inside the caller's
 * transaction: post the journal entry to the ledger, and confirm the order with the ticket service.
 * The unique (payment_id, topic) index makes this safe to call twice.
 */
export async function enqueueFollowUps(tx: Tx, payment: PaymentRow, now: Date): Promise<void> {
  if (
    payment.status !== 'SUCCEEDED' ||
    !payment.transactionId ||
    !payment.paymentReference ||
    !payment.succeededAt
  ) {
    throw new Error(`Payment ${payment.id} is not a completed success`);
  }
  const paidAt = payment.succeededAt.toISOString();
  const ledger = ledgerPayloadSchema.parse({
    sourceRef: payment.id,
    transactionId: payment.transactionId,
    orderId: payment.orderId,
    orderNumber: payment.orderNumber,
    paymentReference: payment.paymentReference,
    method: payment.method,
    occurredAt: paidAt,
    currency: payment.currency,
    amountMinor: payment.amountMinor,
    lines: payment.lineItems.map((line) => ({
      ticketCode: line.ticketCode,
      quantity: line.quantity,
      amountMinor: line.amountMinor,
    })),
  });
  const confirm = confirmPayloadSchema.parse({
    orderId: payment.orderId,
    paymentId: payment.id,
    transactionId: payment.transactionId,
    paidAt,
  });
  await tx
    .insert(outbox)
    .values([
      {
        id: newId(),
        paymentId: payment.id,
        topic: 'ledger.post_entry',
        payload: ledger,
        nextAttemptAt: now,
        createdAt: now,
      },
      {
        id: newId(),
        paymentId: payment.id,
        topic: 'ticket.confirm_order',
        payload: confirm,
        nextAttemptAt: now,
        createdAt: now,
      },
    ])
    .onConflictDoNothing();
}
