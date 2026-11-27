import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { idempotencyKeys } from '../db/schema.js';
import type { JsonValue } from '../json.js';
import { newId } from './ids.js';

/** How long one attempt may hold a key before a retry is allowed to take over (crash recovery). */
export const LEASE_MS = 30_000;

export type ClaimResult =
  | { kind: 'claimed'; paymentId: string }
  | { kind: 'replay'; status: number; body: JsonValue }
  | { kind: 'conflict'; status: 409 | 422; code: string; title: string };

/**
 * Claims an Idempotency-Key for one request.
 * - first use: reserves a payment id and returns it
 * - same key, same request, finished: returns the stored response (replay)
 * - same key, same request, still running: 409
 * - same key, different request: 422
 * - same key, earlier attempt crashed (lease expired): takes it over with the SAME payment id
 */
export async function claimKey(
  db: Db,
  clientId: string,
  key: string,
  requestHash: string,
  now: Date,
): Promise<ClaimResult> {
  return db.transaction(async (tx) => {
    const lockedUntil = new Date(now.getTime() + LEASE_MS);
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({
        clientId,
        key,
        requestHash,
        paymentId: newId(),
        status: 'IN_PROGRESS',
        lockedUntil,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ paymentId: idempotencyKeys.paymentId });
    const first = inserted[0];
    if (first) return { kind: 'claimed', paymentId: first.paymentId };

    const [row] = await tx
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.clientId, clientId), eq(idempotencyKeys.key, key)))
      .for('update');
    if (!row) throw new Error('Idempotency key disappeared during claim');

    if (row.requestHash !== requestHash) {
      return {
        kind: 'conflict',
        status: 422,
        code: 'idempotency_key_reused',
        title: 'This Idempotency-Key was already used for a different request',
      };
    }
    if (row.status === 'COMPLETED' && row.responseStatus !== null && row.responseBody !== null) {
      return { kind: 'replay', status: row.responseStatus, body: row.responseBody };
    }
    if (row.lockedUntil > now) {
      return {
        kind: 'conflict',
        status: 409,
        code: 'request_in_progress',
        title: 'A request with this Idempotency-Key is still being processed',
      };
    }
    await tx
      .update(idempotencyKeys)
      .set({ lockedUntil, updatedAt: now })
      .where(and(eq(idempotencyKeys.clientId, clientId), eq(idempotencyKeys.key, key)));
    return { kind: 'claimed', paymentId: row.paymentId };
  });
}

/** Stores the final response so every retry with this key gets exactly the same answer. */
export async function completeKey(
  tx: Db | Tx,
  clientId: string,
  key: string,
  status: number,
  body: JsonValue,
  now: Date,
): Promise<void> {
  await tx
    .update(idempotencyKeys)
    .set({ status: 'COMPLETED', responseStatus: status, responseBody: body, updatedAt: now })
    .where(and(eq(idempotencyKeys.clientId, clientId), eq(idempotencyKeys.key, key)));
}

/** Lets an immediate retry take the key over after a transient failure (nothing was stored). */
export async function releaseKey(db: Db, clientId: string, key: string, now: Date): Promise<void> {
  await db
    .update(idempotencyKeys)
    .set({ lockedUntil: now, updatedAt: now })
    .where(
      and(
        eq(idempotencyKeys.clientId, clientId),
        eq(idempotencyKeys.key, key),
        eq(idempotencyKeys.status, 'IN_PROGRESS'),
      ),
    );
}
