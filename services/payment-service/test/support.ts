import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { z } from 'zod';
import type { Config } from '@/config.js';
import { createDb } from '@/db/client.js';

export const API_KEY = 'pk_test_0123456789abcdef';
export const TICKET_SECRET = 't'.repeat(40);
export const LEDGER_SECRET = 'l'.repeat(40);

const adminUrl =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:55432/postgres';

/** Fresh database for the run, migrated with the real migration files. */
export async function freshDatabase(name: string) {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  return { db, pool, url: url.toString() };
}

export type FakeOrder = {
  id: string;
  orderNumber: string;
  status: 'PENDING_PAYMENT' | 'PAYMENT_IN_PROGRESS' | 'PAID' | 'EXPIRED';
  totalMinor: number;
  currency: string;
  items: { code: string; name: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number }[];
  paymentId: string | null;
  expiresAt: string;
};

export type Call = { path: string; body: string };

/**
 * Stand-ins for the ticket and ledger services. They verify the HMAC signature exactly like the real
 * services, so these tests also prove the client signs correctly.
 */
export class FakeServices {
  orders = new Map<string, FakeOrder>();
  calls: Call[] = [];
  beginStatus: number | null = null;
  ledgerStatuses: number[] = [];
  ticketDown = false;
  private server: Server | null = null;

  get url(): string {
    const address = this.server?.address();
    if (!address || typeof address === 'string') throw new Error('not started');
    return `http://127.0.0.1:${address.port}`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  reset(): void {
    this.orders.clear();
    this.calls = [];
    this.beginStatus = null;
    this.ledgerStatuses = [];
    this.ticketDown = false;
  }

  addOrder(partial: Partial<FakeOrder> & { id: string }): FakeOrder {
    const order: FakeOrder = {
      orderNumber: 'ET-20261127-TEST01',
      status: 'PENDING_PAYMENT',
      totalMinor: 70000,
      currency: 'AED',
      items: [
        { code: 'GOLD', name: 'Gold', quantity: 2, unitPriceMinor: 10000, lineTotalMinor: 20000 },
        { code: 'VIP', name: 'VIP', quantity: 1, unitPriceMinor: 50000, lineTotalMinor: 50000 },
      ],
      paymentId: null,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      ...partial,
    };
    this.orders.set(order.id, order);
    return order;
  }

  private verify(req: IncomingMessage, body: string): boolean {
    const clientId = req.headers['x-client-id'];
    const secret =
      clientId === 'payment-service' && req.url?.startsWith('/internal/journal')
        ? LEDGER_SECRET
        : TICKET_SECRET;
    const ts = String(req.headers['x-timestamp'] ?? '');
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const expected = createHmac('sha256', secret)
      .update([req.method, req.url, ts, bodyHash].join('\n'))
      .digest('hex');
    const got = Buffer.from(String(req.headers['x-signature'] ?? ''));
    return got.length === expected.length && timingSafeEqual(got, Buffer.from(expected));
  }

  private send(res: ServerResponse, status: number, body: object): void {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const path = req.url ?? '';
    this.calls.push({ path, body });
    if (!this.verify(req, body)) {
      this.send(res, 401, { code: 'invalid_signature', title: 'bad signature' });
      return;
    }

    if (path === '/internal/journal-entries') {
      const status = this.ledgerStatuses.shift() ?? 201;
      if (status >= 400) {
        this.send(res, status, { code: `ledger_${status}`, title: 'ledger said no' });
        return;
      }
      this.send(res, status, { id: '0190f0f0-0000-7000-8000-00000000aaaa', seq: 1 });
      return;
    }

    if (this.ticketDown) {
      this.send(res, 503, { code: 'down', title: 'down' });
      return;
    }
    const match = /^\/internal\/orders\/([0-9a-f-]+)(\/begin-payment|\/confirm)?$/.exec(path);
    const order = match?.[1] ? this.orders.get(match[1]) : undefined;
    if (!order) {
      this.send(res, 404, { code: 'order_not_found', title: 'Order not found' });
      return;
    }

    if (match?.[2] === '/begin-payment') {
      if (this.beginStatus) {
        this.send(res, this.beginStatus, { code: 'order_expired', title: 'expired' });
        return;
      }
      const { paymentId } = z.object({ paymentId: z.string() }).parse(JSON.parse(body));
      if (order.status === 'PENDING_PAYMENT')
        Object.assign(order, { status: 'PAYMENT_IN_PROGRESS', paymentId });
      else if (order.paymentId !== paymentId) {
        this.send(res, 409, { code: 'payment_in_progress', title: 'busy' });
        return;
      }
    }
    if (match?.[2] === '/confirm') {
      Object.assign(order, { status: 'PAID' });
    }
    this.send(res, 200, order);
  }
}

export async function adminKeys() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const pem = await exportSPKI(publicKey);
  const token = (role = 'admin', issuer = 'eticketing-ticket-service') =>
    new SignJWT({ role, email: 'admin@example.test' })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(issuer)
      .setAudience('eticketing-admin')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);
  return { publicKeyB64: Buffer.from(pem).toString('base64'), publicPem: pem, token };
}

export function testConfig(dbUrl: string, servicesUrl: string, publicPem: string): Config {
  return {
    PORT: 0,
    LOG_LEVEL: 'warn',
    PAYMENTS_DB_URL: dbUrl,
    PUBLIC_API_KEYS: [API_KEY],
    IDEMPOTENCY_HMAC_KEY: 'i'.repeat(40),
    TICKET_SERVICE_URL: servicesUrl,
    TICKET_SERVICE_CLIENT_ID: 'payment-service',
    TICKET_SERVICE_CLIENT_SECRET: TICKET_SECRET,
    LEDGER_SERVICE_URL: servicesUrl,
    LEDGER_SERVICE_CLIENT_ID: 'payment-service',
    LEDGER_SERVICE_CLIENT_SECRET: LEDGER_SECRET,
    ADMIN_JWT_PUBLIC_KEY: publicPem,
    QR_SETTLE_SECONDS: 8,
    QR_PAYEE: 'eticketing@demo',
    WORKER_POLL_MS: 1000,
  };
}
