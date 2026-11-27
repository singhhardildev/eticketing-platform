import { z } from 'zod';

// Mirrors the services' OpenAPI documents (Swagger at /api/tickets/swagger, /api/payments/docs,
// /api/ledger/docs). Every response is parsed with these schemas, so a contract change shows up as a
// clear error instead of a broken screen.

export const ticketTypeSchema = z.object({
  code: z.string(),
  name: z.string(),
  priceMinor: z.number(),
  currency: z.string(),
  quota: z.number(),
  available: z.number(),
});
export type TicketType = z.infer<typeof ticketTypeSchema>;

export const orderStatusSchema = z.enum(['PENDING_PAYMENT', 'PAYMENT_IN_PROGRESS', 'PAID', 'EXPIRED']);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const orderSchema = z.object({
  id: z.string(),
  orderNumber: z.string(),
  status: orderStatusSchema,
  totalMinor: z.number(),
  currency: z.string(),
  items: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      quantity: z.number(),
      unitPriceMinor: z.number(),
      lineTotalMinor: z.number(),
    }),
  ),
  tickets: z.array(z.object({ code: z.string(), ticketType: z.string(), issuedAt: z.string() })),
  paymentId: z.string().nullable(),
  transactionId: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  paidAt: z.string().nullable(),
});
export type Order = z.infer<typeof orderSchema>;

export const paymentMethodSchema = z.object({ method: z.string(), displayName: z.string() });
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export const paymentSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  orderNumber: z.string(),
  method: z.string(),
  status: z.enum(['PENDING', 'SUCCEEDED']),
  amountMinor: z.number(),
  currency: z.string(),
  transactionId: z.string().nullable(),
  paymentReference: z.string().nullable(),
  succeededAt: z.string().nullable(),
  settlesAt: z.string().nullable(),
  createdAt: z.string(),
  details: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('CARD'),
      brand: z.string(),
      last4: z.string(),
      expMonth: z.number(),
      expYear: z.number(),
    }),
    z.object({ type: z.literal('QR'), scheme: z.string(), payload: z.string() }),
  ]),
});
export type Payment = z.infer<typeof paymentSchema>;

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), page: z.number(), pageSize: z.number(), total: z.number() });
export type Page<T> = { items: T[]; page: number; pageSize: number; total: number };

export const availabilitySchema = z.object({
  code: z.string(),
  name: z.string(),
  priceMinor: z.number(),
  currency: z.string(),
  quota: z.number(),
  reserved: z.number(),
  sold: z.number(),
  available: z.number(),
});
export type Availability = z.infer<typeof availabilitySchema>;

export const outboxMessageSchema = z.object({
  id: z.string(),
  paymentId: z.string(),
  topic: z.string(),
  attempts: z.number(),
  state: z.enum(['PENDING', 'DELIVERED', 'DEAD']),
  nextAttemptAt: z.string(),
  deliveredAt: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
});
export type OutboxMessage = z.infer<typeof outboxMessageSchema>;

export const journalEntrySchema = z.object({
  id: z.string(),
  seq: z.number(),
  sourceRef: z.string(),
  transactionId: z.string(),
  orderId: z.string(),
  orderNumber: z.string(),
  paymentReference: z.string(),
  description: z.string(),
  currency: z.string(),
  occurredAt: z.string(),
  postedAt: z.string(),
  prevHash: z.string(),
  hash: z.string(),
  keyId: z.string().nullable(),
  signature: z.string().nullable(),
  lines: z.array(
    z.object({
      lineNo: z.number(),
      accountCode: z.string(),
      accountName: z.string(),
      side: z.enum(['DEBIT', 'CREDIT']),
      amountMinor: z.number(),
    }),
  ),
});
export type JournalEntry = z.infer<typeof journalEntrySchema>;

export const accountBalanceSchema = z.object({
  code: z.string(),
  name: z.string(),
  type: z.string(),
  normalSide: z.string(),
  debitsMinor: z.number(),
  creditsMinor: z.number(),
  balanceMinor: z.number(),
});
export type AccountBalance = z.infer<typeof accountBalanceSchema>;

export const trialBalanceSchema = z.object({
  totalDebitsMinor: z.number(),
  totalCreditsMinor: z.number(),
  balanced: z.boolean(),
  entries: z.number(),
  accounts: z.array(accountBalanceSchema),
});
export type TrialBalance = z.infer<typeof trialBalanceSchema>;

export const chainVerificationSchema = z.object({
  valid: z.boolean(),
  entriesChecked: z.number(),
  headHash: z.string(),
  keyId: z.string(),
  brokenAtSeq: z.number().nullable(),
  reason: z.string().nullable(),
});
export type ChainVerification = z.infer<typeof chainVerificationSchema>;

export const problemSchema = z.object({
  title: z.string().optional(),
  code: z.string().optional(),
  detail: z.string().optional(),
});
