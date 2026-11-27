import { and, eq, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { paymentEvents, payments } from '../db/schema.js';
import { enqueueFollowUps } from '../payments/follow-ups.js';
import { newId, paymentReference } from '../payments/ids.js';

/**
 * Completes QR payments whose simulated scan time has passed.
 * FOR UPDATE SKIP LOCKED lets several replicas run this at once without settling a payment twice.
 * Returns how many payments were settled.
 */
export async function settleDueQrPayments(db: Db, now: Date, limit = 50): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.status, 'PENDING'), lte(payments.settlesAt, now)))
      .orderBy(payments.settlesAt)
      .limit(limit)
      .for('update', { skipLocked: true });

    let settled = 0;
    for (const { id } of due) {
      const [row] = await tx
        .update(payments)
        .set({
          status: 'SUCCEEDED',
          transactionId: newId(),
          paymentReference: paymentReference(now),
          succeededAt: now,
        })
        .where(and(eq(payments.id, id), eq(payments.status, 'PENDING')))
        .returning();
      if (!row) continue;
      await tx.insert(paymentEvents).values({
        paymentId: id,
        fromStatus: 'PENDING',
        toStatus: 'SUCCEEDED',
        at: now,
        note: 'QR scan settled',
      });
      await enqueueFollowUps(tx, row, now);
      settled++;
    }
    return settled;
  });
}
