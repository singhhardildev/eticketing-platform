import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '@/app.js';
import type { Db } from '@/db/client.js';
import { outbox, payments } from '@/db/schema.js';
import type { OutboxDispatcher } from '@/workers/outbox-dispatcher.js';
import { settleDueQrPayments } from '@/workers/qr-settler.js';
import { adminKeys, API_KEY, FakeServices, freshDatabase, testConfig } from './support.js';

const nextYear = new Date().getUTCFullYear() + 1;
const card = {
  number: '4242 4242 4242 4242',
  expMonth: 12,
  expYear: nextYear,
  cvc: '123',
  holderName: 'Test User',
};

let db: Db;
let closeDb: () => Promise<void>;
let app: FastifyInstance;
let dispatcher: OutboxDispatcher;
let token: (role?: string, issuer?: string) => Promise<string>;
const fakes = new FakeServices();

beforeAll(async () => {
  const fresh = await freshDatabase('payments_test');
  db = fresh.db;
  closeDb = () => fresh.pool.end();
  await fakes.start();
  const keys = await adminKeys();
  token = keys.token;
  const built = await buildApp(testConfig(fresh.url, fakes.url, keys.publicPem), db, { logger: false });
  app = built.app;
  dispatcher = built.dispatcher;
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await fakes.stop();
  await closeDb();
});

beforeEach(async () => {
  fakes.reset();
  await db.execute(sql`TRUNCATE payment_events, outbox, payments, idempotency_keys`);
});

function pay(body: object, key: string = randomUUID()) {
  return app.inject({
    method: 'POST',
    url: '/api/payments',
    headers: { 'x-api-key': API_KEY, 'idempotency-key': key },
    payload: body,
  });
}

describe('POST /api/payments', () => {
  it('requires the API key and an idempotency key', async () => {
    const orderId = randomUUID();
    const noKey = await app.inject({ method: 'POST', url: '/api/payments', payload: {} });
    expect(noKey.statusCode).toBe(401);
    const noIdem = await app.inject({
      method: 'POST',
      url: '/api/payments',
      headers: { 'x-api-key': API_KEY },
      payload: { orderId, method: 'CARD', details: card },
    });
    expect(noIdem.statusCode).toBe(400);
  });

  it('rejects an invalid card before touching anything', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const res = await pay({
      orderId: order.id,
      method: 'CARD',
      details: { ...card, number: '4242424242424241' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(fakes.calls).toHaveLength(0);
  });

  it('card: succeeds with transaction id, reference and timestamp, charging the order total', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const res = await pay({ orderId: order.id, method: 'CARD', details: card, amountMinor: 1 });
    expect(res.statusCode).toBe(201);
    const body = res.json<Record<string, string | number | null>>();
    expect(body.status).toBe('SUCCEEDED');
    expect(body.amountMinor).toBe(70000);
    expect(body.transactionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.paymentReference).toMatch(/^PAY-\d{8}-/);
    expect(body.succeededAt).toBeTruthy();
    expect(res.body).not.toContain('4242424242424242');

    const messages = await db.select().from(outbox);
    expect(messages.map((m) => m.topic).sort()).toEqual(['ledger.post_entry', 'ticket.confirm_order']);
    const ledger = messages.find((m) => m.topic === 'ledger.post_entry');
    expect(ledger?.payload).toMatchObject({
      sourceRef: body.id,
      amountMinor: 70000,
      lines: [
        { ticketCode: 'GOLD', amountMinor: 20000 },
        { ticketCode: 'VIP', amountMinor: 50000 },
      ],
    });
  });

  it('same key + same body replays the first response and never charges twice', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const key = randomUUID();
    const first = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    const second = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(fakes.calls.filter((c) => c.path.endsWith('/begin-payment'))).toHaveLength(1);
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('same key + different body is rejected', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const key = randomUUID();
    await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    const other = await pay(
      { orderId: order.id, method: 'CARD', details: { ...card, holderName: 'Someone Else' } },
      key,
    );
    expect(other.statusCode).toBe(422);
    expect(other.json<{ code: string }>().code).toBe('idempotency_key_reused');
  });

  it('20 parallel requests with one key create exactly one payment', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => pay({ orderId: order.id, method: 'CARD', details: card }, key)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.every((c) => c === 201 || c === 409)).toBe(true);
    expect(codes).toContain(201);
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('a second payment for the same order is refused', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    expect((await pay({ orderId: order.id, method: 'CARD', details: card })).statusCode).toBe(201);
    const again = await pay({ orderId: order.id, method: 'CARD', details: card });
    expect(again.statusCode).toBe(409);
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('unknown order -> 404, expired hold -> 409, and both answers are stored for retries', async () => {
    const missing = await pay({ orderId: randomUUID(), method: 'CARD', details: card });
    expect(missing.statusCode).toBe(404);

    const order = fakes.addOrder({ id: randomUUID() });
    fakes.beginStatus = 409;
    const key = randomUUID();
    const expired = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    expect(expired.statusCode).toBe(409);
    fakes.beginStatus = null;
    const replay = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    expect(replay.statusCode).toBe(409);
    expect(await db.select().from(payments)).toHaveLength(0);
  });

  it('ticket service down -> 503, then a retry with the same key completes with the same payment id', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const key = randomUUID();
    fakes.ticketDown = true;
    const down = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    expect(down.statusCode).toBe(503);
    fakes.ticketDown = false;
    const retry = await pay({ orderId: order.id, method: 'CARD', details: card }, key);
    expect(retry.statusCode).toBe(201);
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('QR: pending for 8 seconds, then settled with ids and follow-ups queued', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    const res = await pay({ orderId: order.id, method: 'QR', details: { scheme: 'UPI' } });
    expect(res.statusCode).toBe(202);
    const pending = res.json<{
      id: string;
      status: string;
      transactionId: string | null;
      settlesAt: string;
    }>();
    expect(pending.status).toBe('PENDING');
    expect(pending.transactionId).toBeNull();
    const settlesAt = new Date(pending.settlesAt);

    expect(await settleDueQrPayments(db, new Date(settlesAt.getTime() - 1000))).toBe(0);
    expect(await settleDueQrPayments(db, settlesAt)).toBe(1);

    const polled = await app.inject({
      url: `/api/payments/${pending.id}`,
      headers: { 'x-api-key': API_KEY },
    });
    const done = polled.json<{ status: string; transactionId: string; paymentReference: string }>();
    expect(done.status).toBe('SUCCEEDED');
    expect(done.transactionId).toBeTruthy();
    expect(done.paymentReference).toBeTruthy();
    expect(await db.select().from(outbox).where(eq(outbox.paymentId, pending.id))).toHaveLength(2);
    // Settling again does nothing.
    expect(await settleDueQrPayments(db, new Date(settlesAt.getTime() + 60_000))).toBe(0);
  });
});

describe('outbox delivery', () => {
  it('delivers to the ledger and the ticket service', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    await pay({ orderId: order.id, method: 'CARD', details: card });
    const stats = await dispatcher.dispatchDue();
    expect(stats).toEqual({ delivered: 2, retried: 0, dead: 0 });
    expect(fakes.calls.map((c) => c.path)).toContain('/internal/journal-entries');
    expect(fakes.calls.map((c) => c.path)).toContain(`/internal/orders/${order.id}/confirm`);
    expect(fakes.orders.get(order.id)?.status).toBe('PAID');
  });

  it('retries with backoff when the ledger is down, and dead-letters a request the ledger rejects', async () => {
    const order = fakes.addOrder({ id: randomUUID() });
    await pay({ orderId: order.id, method: 'CARD', details: card });
    fakes.ledgerStatuses = [500];
    expect(await dispatcher.dispatchDue()).toEqual({ delivered: 1, retried: 1, dead: 0 });
    const [retry] = await db.select().from(outbox).where(eq(outbox.topic, 'ledger.post_entry'));
    expect(retry?.deliveredAt).toBeNull();
    expect(retry?.lastError).toContain('500');
    expect(retry?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // Not due yet: nothing happens.
    expect(await dispatcher.dispatchDue()).toEqual({ delivered: 0, retried: 0, dead: 0 });
    await db.update(outbox).set({ nextAttemptAt: new Date(0) });
    fakes.ledgerStatuses = [422];
    expect(await dispatcher.dispatchDue()).toEqual({ delivered: 0, retried: 0, dead: 1 });
    const [dead] = await db.select().from(outbox).where(eq(outbox.topic, 'ledger.post_entry'));
    expect(dead?.deadAt).not.toBeNull();
    expect(dead?.attempts).toBe(2);
  });
});

describe('backoffice endpoints', () => {
  it('require a valid admin session JWT', async () => {
    expect((await app.inject({ url: '/api/payments/admin/transactions' })).statusCode).toBe(401);
    const wrongRole = await token('viewer');
    expect(
      (
        await app.inject({
          url: '/api/payments/admin/transactions',
          headers: { cookie: `admin_session=${wrongRole}` },
        })
      ).statusCode,
    ).toBe(401);
    const wrongIssuer = await token('admin', 'someone-else');
    expect(
      (
        await app.inject({
          url: '/api/payments/admin/transactions',
          headers: { cookie: `admin_session=${wrongIssuer}` },
        })
      ).statusCode,
    ).toBe(401);

    const order = fakes.addOrder({ id: randomUUID() });
    await pay({ orderId: order.id, method: 'CARD', details: card });
    const ok = await app.inject({
      url: '/api/payments/admin/transactions?page=1&pageSize=10',
      headers: { cookie: `x=1; admin_session=${await token()}` },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ total: number }>().total).toBe(1);

    const box = await app.inject({
      url: '/api/payments/admin/outbox?state=PENDING',
      headers: { cookie: `admin_session=${await token()}` },
    });
    expect(box.json<{ total: number }>().total).toBe(2);
  });
});
