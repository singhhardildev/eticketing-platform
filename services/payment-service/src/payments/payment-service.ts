import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { TicketClient, TicketOrder } from '../clients/ticket-client.js';
import { UpstreamError } from '../clients/signed-fetch.js';
import type { Db } from '../db/client.js';
import { type LineItem, paymentEvents, payments, type PaymentRow } from '../db/schema.js';
import { type Problem, problem, problemSchema } from '../http/problem.js';
import { canonicalJson, type JsonObject, type JsonValue } from '../json.js';
import type { PaymentMethodRegistry } from '../payment-methods/registry.js';
import { type PaymentDto, paymentSchema, toDto } from './dto.js';
import { enqueueFollowUps } from './follow-ups.js';
import { claimKey, completeKey, releaseKey } from './idempotency.js';
import { newId, paymentReference } from './ids.js';

export type CreatePaymentRequest = {
  orderId: string;
  method: string;
  details: JsonObject;
};

const PROBLEM_STATUSES = [404, 409, 422, 503] as const;
type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

/** Either a payment (201 succeeded, 202 pending) or an RFC 7807 problem. */
export type Outcome =
  | { kind: 'payment'; status: 201 | 202; payment: PaymentDto }
  | { kind: 'problem'; status: ProblemStatus; problem: Problem };

const paymentOutcome = (payment: PaymentDto): Outcome => ({
  kind: 'payment',
  status: payment.status === 'SUCCEEDED' ? 201 : 202,
  payment,
});

const problemOutcome = (status: ProblemStatus, code: string, title: string, detail?: string): Outcome => ({
  kind: 'problem',
  status,
  problem: problem(status, code, title, detail),
});

/** Rebuilds a stored response, validating it again so a replay can never return a malformed body. */
function fromStored(status: number, body: JsonValue): Outcome {
  if (status === 201 || status === 202)
    return { kind: 'payment', status, payment: paymentSchema.parse(body) };
  const problemStatus = PROBLEM_STATUSES.find((s) => s === status);
  if (problemStatus === undefined) throw new Error(`Unexpected stored response status ${status}`);
  return { kind: 'problem', status: problemStatus, problem: problemSchema.parse(body) };
}

function stored(outcome: Outcome): JsonValue {
  return outcome.kind === 'payment' ? outcome.payment : outcome.problem;
}

export type PaymentServiceDeps = {
  db: Db;
  tickets: TicketClient;
  registry: PaymentMethodRegistry;
  clock: () => Date;
  hmacKey: string;
  onSucceeded: () => void;
  log: FastifyBaseLogger;
};

/** The only place a payment is created. Every path below either stores a final answer or releases the key. */
export class PaymentService {
  constructor(private readonly deps: PaymentServiceDeps) {}

  /** Keyed fingerprint of the request; keyed because the request contains a card number. */
  requestHash(request: CreatePaymentRequest): string {
    return createHmac('sha256', this.deps.hmacKey).update(canonicalJson(request)).digest('hex');
  }

  async get(id: string): Promise<PaymentDto | null> {
    const [row] = await this.deps.db.select().from(payments).where(eq(payments.id, id));
    return row ? toDto(row) : null;
  }

  async create(
    clientId: string,
    idempotencyKey: string,
    request: CreatePaymentRequest,
    requestId?: string,
  ): Promise<Outcome> {
    const { db, clock, log } = this.deps;
    const now = clock();
    const claim = await claimKey(db, clientId, idempotencyKey, this.requestHash(request), now);
    if (claim.kind === 'replay') return fromStored(claim.status, claim.body);
    if (claim.kind === 'conflict') return problemOutcome(claim.status, claim.code, claim.title);

    const paymentId = claim.paymentId;
    const finish = async (outcome: Outcome): Promise<Outcome> => {
      await completeKey(db, clientId, idempotencyKey, outcome.status, stored(outcome), clock());
      return outcome;
    };

    try {
      // A retry after a crash may find the payment already written: answer from it.
      const [existing] = await db.select().from(payments).where(eq(payments.id, paymentId));
      if (existing) return await finish(paymentOutcome(toDto(existing)));

      const handler = this.deps.registry.get(request.method);
      if (!handler) {
        return await finish(
          problemOutcome(422, 'unsupported_method', `Payment method ${request.method} is not available`),
        );
      }

      let order: TicketOrder;
      try {
        order = await this.deps.tickets.getOrder(request.orderId, requestId);
      } catch (err) {
        if (err instanceof UpstreamError && err.status === 404) {
          return await finish(problemOutcome(404, 'order_not_found', 'Order not found'));
        }
        throw err;
      }

      const notPayable = this.checkPayable(order, paymentId);
      if (notPayable) return await finish(notPayable);

      const lineItems: LineItem[] = order.items.map((item) => ({
        ticketCode: item.code,
        quantity: item.quantity,
        amountMinor: item.lineTotalMinor,
      }));
      if (lineItems.reduce((sum, line) => sum + line.amountMinor, 0) !== order.totalMinor) {
        return await finish(
          problemOutcome(422, 'order_inconsistent', 'Order lines do not add up to the order total'),
        );
      }

      // The amount always comes from the order, never from the client.
      const result = handler.initiate(request.details, {
        paymentId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountMinor: order.totalMinor,
        currency: order.currency,
        now,
      });

      try {
        await this.deps.tickets.beginPayment(order.id, paymentId, requestId);
      } catch (err) {
        if (err instanceof UpstreamError && err.status === 409) {
          return await finish(problemOutcome(409, err.code, 'This order cannot be paid', err.message));
        }
        throw err;
      }

      const row = await db.transaction(async (tx) => {
        const succeeded = result.kind === 'succeeded';
        const [inserted] = await tx
          .insert(payments)
          .values({
            id: paymentId,
            orderId: order.id,
            orderNumber: order.orderNumber,
            method: handler.method,
            status: succeeded ? 'SUCCEEDED' : 'PENDING',
            amountMinor: order.totalMinor,
            currency: order.currency,
            transactionId: succeeded ? newId() : null,
            paymentReference: succeeded ? paymentReference(now) : null,
            details: result.details,
            lineItems,
            settlesAt: result.kind === 'pending' ? result.settlesAt : null,
            succeededAt: succeeded ? now : null,
            createdAt: now,
          })
          .returning();
        if (!inserted) throw new Error('Payment insert returned no row');
        await tx.insert(paymentEvents).values({
          paymentId,
          fromStatus: null,
          toStatus: inserted.status,
          at: now,
          note: `${handler.method} payment created`,
        });
        if (succeeded) await enqueueFollowUps(tx, inserted, now);
        await completeKey(tx, clientId, idempotencyKey, succeeded ? 201 : 202, toDto(inserted), now);
        return inserted;
      });

      log.info(
        {
          paymentId,
          orderId: order.id,
          method: handler.method,
          status: row.status,
          amountMinor: row.amountMinor,
        },
        'payment created',
      );
      if (row.status === 'SUCCEEDED') this.deps.onSucceeded();
      return paymentOutcome(toDto(row));
    } catch (err) {
      // Nothing final was stored: let the client retry with the same key (it keeps the same payment id).
      await releaseKey(db, clientId, idempotencyKey, clock());
      if (err instanceof UpstreamError) {
        log.warn({ err: err.message, paymentId }, 'payment deferred: upstream unavailable');
        return problemOutcome(
          503,
          'upstream_unavailable',
          'A dependent service is unavailable. Retry with the same Idempotency-Key.',
        );
      }
      throw err;
    }
  }

  private checkPayable(order: TicketOrder, paymentId: string): Outcome | null {
    switch (order.status) {
      case 'PENDING_PAYMENT':
        return null;
      case 'PAYMENT_IN_PROGRESS':
        return order.paymentId === paymentId
          ? null
          : problemOutcome(409, 'payment_in_progress', 'Another payment for this order is in progress');
      case 'PAID':
        return order.paymentId === paymentId
          ? null
          : problemOutcome(409, 'order_already_paid', 'This order is already paid');
      case 'EXPIRED':
        return problemOutcome(409, 'order_expired', 'The hold on this order has expired');
    }
  }
}

export type { PaymentRow };
