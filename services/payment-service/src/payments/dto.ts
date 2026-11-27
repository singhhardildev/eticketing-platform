import { z } from 'zod';
import type { PaymentRow } from '../db/schema.js';

export const paymentDetailsSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CARD'),
    brand: z.string(),
    last4: z.string(),
    expMonth: z.number().int(),
    expYear: z.number().int(),
  }),
  z.object({ type: z.literal('QR'), scheme: z.string(), payload: z.string() }),
]);

export const paymentSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  orderNumber: z.string(),
  method: z.string(),
  status: z.enum(['PENDING', 'SUCCEEDED']),
  amountMinor: z.number().int().describe('Amount in minor units (fils). 70000 = 700.00 AED.'),
  currency: z.string(),
  transactionId: z.uuid().nullable().describe('Set when the payment succeeds.'),
  paymentReference: z
    .string()
    .nullable()
    .describe('Customer-facing reference, set when the payment succeeds.'),
  succeededAt: z.string().nullable(),
  settlesAt: z.string().nullable().describe('For QR payments: when the simulated scan completes.'),
  createdAt: z.string(),
  details: paymentDetailsSchema,
});

export type PaymentDto = z.infer<typeof paymentSchema>;

export function toDto(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    method: row.method,
    status: row.status,
    amountMinor: row.amountMinor,
    currency: row.currency,
    transactionId: row.transactionId,
    paymentReference: row.paymentReference,
    succeededAt: row.succeededAt?.toISOString() ?? null,
    settlesAt: row.status === 'PENDING' ? (row.settlesAt?.toISOString() ?? null) : null,
    createdAt: row.createdAt.toISOString(),
    details: row.details,
  };
}
