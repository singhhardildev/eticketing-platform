import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { JsonObject, JsonValue } from '../json.js';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED';

/** What we keep about how the customer paid. Never the full card number or the CVC. */
export type PaymentDetails =
  | { type: 'CARD'; brand: string; last4: string; expMonth: number; expYear: number }
  | { type: 'QR'; scheme: string; payload: string };

/** Snapshot of the order lines at payment time; the ledger splits revenue by ticket type from this. */
export type LineItem = { ticketCode: string; quantity: number; amountMinor: number };

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    orderNumber: varchar('order_number', { length: 32 }).notNull(),
    method: varchar('method', { length: 32 }).notNull(),
    status: varchar('status', { length: 16 }).$type<PaymentStatus>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    transactionId: uuid('transaction_id'),
    paymentReference: varchar('payment_reference', { length: 32 }),
    details: jsonb('details').$type<PaymentDetails>().notNull(),
    lineItems: jsonb('line_items').$type<LineItem[]>().notNull(),
    settlesAt: ts('settles_at'),
    succeededAt: ts('succeeded_at'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    check('ck_payments_status', sql`${t.status} IN ('PENDING', 'SUCCEEDED')`),
    check('ck_payments_amount_positive', sql`${t.amountMinor} > 0`),
    check('ck_payments_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'ck_payments_succeeded_has_ids',
      sql`${t.status} <> 'SUCCEEDED' OR (${t.transactionId} IS NOT NULL AND ${t.paymentReference} IS NOT NULL AND ${t.succeededAt} IS NOT NULL)`,
    ),
    check('ck_payments_pending_has_settle_time', sql`${t.status} <> 'PENDING' OR ${t.settlesAt} IS NOT NULL`),
    // Payments cannot fail in this simulation, so every payment is "live": one per order, full stop.
    uniqueIndex('ux_payments_order_id').on(t.orderId),
    uniqueIndex('ux_payments_transaction_id').on(t.transactionId),
    uniqueIndex('ux_payments_payment_reference').on(t.paymentReference),
    index('ix_payments_pending_settles_at')
      .on(t.settlesAt)
      .where(sql`${t.status} = 'PENDING'`),
    index('ix_payments_created_at').on(t.createdAt),
  ],
);

export type IdempotencyStatus = 'IN_PROGRESS' | 'COMPLETED';

/**
 * One row per (client, Idempotency-Key). The payment id is reserved when the key is first claimed,
 * so a retry after a crash continues the same payment instead of starting a second one.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    clientId: varchar('client_id', { length: 64 }).notNull(),
    key: varchar('key', { length: 128 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    paymentId: uuid('payment_id').notNull(),
    status: varchar('status', { length: 16 }).$type<IdempotencyStatus>().notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body').$type<JsonValue>(),
    lockedUntil: ts('locked_until').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'pk_idempotency_keys', columns: [t.clientId, t.key] }),
    check('ck_idempotency_status', sql`${t.status} IN ('IN_PROGRESS', 'COMPLETED')`),
    check(
      'ck_idempotency_completed_has_response',
      sql`${t.status} <> 'COMPLETED' OR (${t.responseStatus} IS NOT NULL AND ${t.responseBody} IS NOT NULL)`,
    ),
  ],
);

export type OutboxTopic = 'ledger.post_entry' | 'ticket.confirm_order';

/**
 * Transactional outbox: follow-up calls are written in the same transaction as the successful payment,
 * then delivered (and retried) by a worker. A crash can delay them, never lose them.
 */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    topic: varchar('topic', { length: 64 }).$type<OutboxTopic>().notNull(),
    payload: jsonb('payload').$type<JsonObject>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at').notNull(),
    lockedUntil: ts('locked_until'),
    deliveredAt: ts('delivered_at'),
    deadAt: ts('dead_at'),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    check('ck_outbox_topic', sql`${t.topic} IN ('ledger.post_entry', 'ticket.confirm_order')`),
    check('ck_outbox_attempts', sql`${t.attempts} >= 0`),
    uniqueIndex('ux_outbox_payment_topic').on(t.paymentId, t.topic),
    index('ix_outbox_due')
      .on(t.nextAttemptAt)
      .where(sql`${t.deliveredAt} IS NULL AND ${t.deadAt} IS NULL`),
  ],
);

/** Append-only history of every payment status change. */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    fromStatus: varchar('from_status', { length: 16 }).$type<PaymentStatus>(),
    toStatus: varchar('to_status', { length: 16 }).$type<PaymentStatus>().notNull(),
    at: ts('at').notNull(),
    note: varchar('note', { length: 256 }),
  },
  (t) => [index('ix_payment_events_payment_id').on(t.paymentId, t.at)],
);

export type PaymentRow = typeof payments.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
