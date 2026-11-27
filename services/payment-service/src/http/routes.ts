import { and, count, desc, eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { outbox, paymentEvents, payments } from '../db/schema.js';
import type { PaymentMethodRegistry } from '../payment-methods/registry.js';
import { paymentSchema, toDto } from '../payments/dto.js';
import type { CreatePaymentRequest, PaymentService } from '../payments/payment-service.js';
import { problem, problemSchema } from './problem.js';

export type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export type RouteDeps = {
  db: Db;
  service: PaymentService;
  registry: PaymentMethodRegistry;
  apiKeyGuard: Guard;
  adminGuard: Guard;
};

const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, 'Idempotency-Key must be 8-128 letters, digits, "-" or "_"');

const paging = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), page: z.number(), pageSize: z.number(), total: z.number() });

export async function registerRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { db, service, registry } = deps;
  const createBody = registry.requestSchema();

  await app.register(async (pub) => {
    const r = pub.withTypeProvider<ZodTypeProvider>();
    r.addHook('onRequest', deps.apiKeyGuard);

    r.get(
      '/api/payments/methods',
      {
        schema: {
          tags: ['Payments'],
          summary: 'Payment methods this deployment accepts (drives the checkout tabs).',
          security: [{ ApiKey: [] }],
          response: { 200: z.array(z.object({ method: z.string(), displayName: z.string() })) },
        },
      },
      async () => registry.list().map((h) => ({ method: h.method, displayName: h.displayName })),
    );

    r.post(
      '/api/payments',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          tags: ['Payments'],
          summary:
            'Pay for an order. Card succeeds at once (201). QR returns 202 PENDING and settles after 8 seconds. Requires an Idempotency-Key header.',
          security: [{ ApiKey: [] }],
          headers: z.object({ 'idempotency-key': idempotencyKey }).loose(),
          body: createBody,
          response: {
            201: paymentSchema,
            202: paymentSchema,
            400: problemSchema,
            404: problemSchema,
            409: problemSchema,
            422: problemSchema,
            503: problemSchema,
          },
        },
      },
      async (request, reply) => {
        const body: CreatePaymentRequest = request.body;
        const outcome = await service.create(
          request.clientId ?? 'anonymous',
          request.headers['idempotency-key'],
          body,
          request.id,
        );
        if (outcome.kind === 'payment') return reply.code(outcome.status).send(outcome.payment);
        return reply.code(outcome.status).type('application/problem+json').send(outcome.problem);
      },
    );

    r.get(
      '/api/payments/:id',
      {
        schema: {
          tags: ['Payments'],
          summary: 'A payment. Poll this while a QR payment is PENDING.',
          security: [{ ApiKey: [] }],
          params: z.object({ id: z.uuid() }),
          response: { 200: paymentSchema, 404: problemSchema },
        },
      },
      async (request, reply) => {
        const payment = await service.get(request.params.id);
        if (!payment) {
          return reply
            .code(404)
            .type('application/problem+json')
            .send(problem(404, 'payment_not_found', 'Payment not found'));
        }
        return payment;
      },
    );
  });

  await app.register(async (adm) => {
    const r = adm.withTypeProvider<ZodTypeProvider>();
    r.addHook('onRequest', deps.adminGuard);

    r.get(
      '/api/payments/admin/transactions',
      {
        schema: {
          tags: ['Backoffice'],
          summary: 'Payments, newest first.',
          querystring: paging.extend({ status: z.enum(['PENDING', 'SUCCEEDED']).optional() }),
          response: { 200: pageOf(paymentSchema) },
        },
      },
      async (request) => {
        const { page, pageSize, status } = request.query;
        const where = status ? eq(payments.status, status) : undefined;
        const [rows, totals] = await Promise.all([
          db
            .select()
            .from(payments)
            .where(where)
            .orderBy(desc(payments.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
          db.select({ n: count() }).from(payments).where(where),
        ]);
        return { items: rows.map(toDto), page, pageSize, total: totals[0]?.n ?? 0 };
      },
    );

    r.get(
      '/api/payments/admin/payments/:id/events',
      {
        schema: {
          tags: ['Backoffice'],
          summary: "Audit trail of one payment's status changes.",
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.array(
              z.object({
                fromStatus: z.string().nullable(),
                toStatus: z.string(),
                at: z.string(),
                note: z.string().nullable(),
              }),
            ),
          },
        },
      },
      async (request) => {
        const rows = await db
          .select()
          .from(paymentEvents)
          .where(eq(paymentEvents.paymentId, request.params.id))
          .orderBy(paymentEvents.id);
        return rows.map((e) => ({
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          at: e.at.toISOString(),
          note: e.note,
        }));
      },
    );

    const outboxItem = z.object({
      id: z.uuid(),
      paymentId: z.uuid(),
      topic: z.string(),
      attempts: z.number(),
      state: z.enum(['PENDING', 'DELIVERED', 'DEAD']),
      nextAttemptAt: z.string(),
      deliveredAt: z.string().nullable(),
      lastError: z.string().nullable(),
      createdAt: z.string(),
    });

    r.get(
      '/api/payments/admin/outbox',
      {
        schema: {
          tags: ['Backoffice'],
          summary: 'Follow-up deliveries to the ledger and ticket services, with retry state.',
          querystring: paging.extend({ state: z.enum(['PENDING', 'DELIVERED', 'DEAD']).optional() }),
          response: { 200: pageOf(outboxItem) },
        },
      },
      async (request) => {
        const { page, pageSize, state } = request.query;
        const filters: Record<'PENDING' | 'DELIVERED' | 'DEAD', SQL | undefined> = {
          PENDING: and(isNull(outbox.deliveredAt), isNull(outbox.deadAt)),
          DELIVERED: isNotNull(outbox.deliveredAt),
          DEAD: isNotNull(outbox.deadAt),
        };
        const where = state ? filters[state] : undefined;
        const [rows, totals] = await Promise.all([
          db
            .select()
            .from(outbox)
            .where(where)
            .orderBy(desc(outbox.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
          db.select({ n: count() }).from(outbox).where(where),
        ]);
        return {
          items: rows.map((m) => ({
            id: m.id,
            paymentId: m.paymentId,
            topic: m.topic,
            attempts: m.attempts,
            state: m.deliveredAt
              ? ('DELIVERED' as const)
              : m.deadAt
                ? ('DEAD' as const)
                : ('PENDING' as const),
            nextAttemptAt: m.nextAttemptAt.toISOString(),
            deliveredAt: m.deliveredAt?.toISOString() ?? null,
            lastError: m.lastError,
            createdAt: m.createdAt.toISOString(),
          })),
          page,
          pageSize,
          total: totals[0]?.n ?? 0,
        };
      },
    );
  });
}
