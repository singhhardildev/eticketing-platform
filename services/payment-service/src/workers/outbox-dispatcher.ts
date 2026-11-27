import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { ZodError } from 'zod';
import type { LedgerClient } from '../clients/ledger-client.js';
import { UpstreamError } from '../clients/signed-fetch.js';
import type { TicketClient } from '../clients/ticket-client.js';
import type { Db } from '../db/client.js';
import { outbox, type OutboxRow } from '../db/schema.js';
import { confirmPayloadSchema, ledgerPayloadSchema } from '../payments/follow-ups.js';

/** How long a worker owns a claimed message before another worker may pick it up. */
const CLAIM_MS = 30_000;

/** Exponential backoff with jitter, capped at 5 minutes. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(300, 2 ** Math.min(attempts, 9)) * 1000;
  return Math.round(base * (0.8 + random() * 0.4));
}

export type DispatchStats = { delivered: number; retried: number; dead: number };

export class OutboxDispatcher {
  constructor(
    private readonly db: Db,
    private readonly tickets: TicketClient,
    private readonly ledger: LedgerClient,
    private readonly clock: () => Date,
    private readonly log: FastifyBaseLogger,
  ) {}

  /** Claims due messages, delivers them and records the result. Safe to run on several replicas. */
  async dispatchDue(limit = 20): Promise<DispatchStats> {
    const now = this.clock();
    const claimed = await this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(
            isNull(outbox.deliveredAt),
            isNull(outbox.deadAt),
            lte(outbox.nextAttemptAt, now),
            or(isNull(outbox.lockedUntil), lt(outbox.lockedUntil, now)),
          ),
        )
        .orderBy(outbox.nextAttemptAt)
        .limit(limit)
        .for('update', { skipLocked: true });
      if (due.length === 0) return [];
      return tx
        .update(outbox)
        .set({ lockedUntil: new Date(now.getTime() + CLAIM_MS), attempts: sql`${outbox.attempts} + 1` })
        .where(
          inArray(
            outbox.id,
            due.map((row) => row.id),
          ),
        )
        .returning();
    });

    const stats: DispatchStats = { delivered: 0, retried: 0, dead: 0 };
    for (const message of claimed) {
      stats[await this.deliver(message)]++;
    }
    return stats;
  }

  private async deliver(message: OutboxRow): Promise<keyof DispatchStats> {
    try {
      if (message.topic === 'ledger.post_entry') {
        const payload = ledgerPayloadSchema.parse(message.payload);
        await this.ledger.postEntry(JSON.stringify(payload));
      } else {
        const payload = confirmPayloadSchema.parse(message.payload);
        await this.tickets.confirm(
          payload.orderId,
          JSON.stringify({
            paymentId: payload.paymentId,
            transactionId: payload.transactionId,
            paidAt: payload.paidAt,
          }),
        );
      }
      await this.db
        .update(outbox)
        .set({ deliveredAt: this.clock(), lockedUntil: null, lastError: null })
        .where(eq(outbox.id, message.id));
      this.log.info(
        { outboxId: message.id, topic: message.topic, paymentId: message.paymentId },
        'outbox delivered',
      );
      return 'delivered';
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // Permanent: the other service rejected the request (4xx) or the stored payload is malformed.
      const permanent = (err instanceof UpstreamError && !err.retryable) || err instanceof ZodError;
      const now = this.clock();
      if (permanent) {
        // A 4xx means retrying the same request cannot succeed: park it for a human, visible in the backoffice.
        await this.db
          .update(outbox)
          .set({ deadAt: now, lockedUntil: null, lastError: reason.slice(0, 1000) })
          .where(eq(outbox.id, message.id));
        this.log.error(
          { outboxId: message.id, topic: message.topic, reason },
          'outbox message dead-lettered',
        );
        return 'dead';
      }
      await this.db
        .update(outbox)
        .set({
          nextAttemptAt: new Date(now.getTime() + backoffMs(message.attempts)),
          lockedUntil: null,
          lastError: reason.slice(0, 1000),
        })
        .where(eq(outbox.id, message.id));
      this.log.warn(
        { outboxId: message.id, topic: message.topic, attempts: message.attempts, reason },
        'outbox retry scheduled',
      );
      return 'retried';
    }
  }
}
