import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { LedgerClient } from './clients/ledger-client.js';
import { TicketClient } from './clients/ticket-client.js';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { adminGuardFactory, apiKeyGuard } from './http/auth.js';
import { problem } from './http/problem.js';
import { registerRoutes } from './http/routes.js';
import { CardHandler } from './payment-methods/card.js';
import { QrHandler } from './payment-methods/qr.js';
import { PaymentMethodRegistry } from './payment-methods/registry.js';
import { PaymentService } from './payments/payment-service.js';
import { OutboxDispatcher } from './workers/outbox-dispatcher.js';

export type AppParts = {
  app: FastifyInstance;
  service: PaymentService;
  dispatcher: OutboxDispatcher;
  tickets: TicketClient;
  ledger: LedgerClient;
};

/**
 * The visitor's address. Traffic only arrives through Cloudflare (CF-Connecting-IP, which it overwrites)
 * or the local gateway (which strips that header and sets X-Real-IP); the service is never exposed directly.
 */
export function clientIp(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  for (const name of ['cf-connecting-ip', 'x-real-ip']) {
    const value = headers[name];
    if (typeof value === 'string' && isIP(value.trim()) !== 0) return value.trim();
  }
  return fallback;
}

export async function buildApp(
  config: Config,
  db: Db,
  options: { clock?: () => Date; onSucceeded?: () => void; logger?: boolean } = {},
): Promise<AppParts> {
  const clock = options.clock ?? (() => new Date());
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ['req.headers["x-api-key"]', 'req.headers.cookie', 'req.headers.authorization'],
          },
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
    bodyLimit: 32 * 1024,
    trustProxy: false,
  });
  const log: FastifyBaseLogger = app.log;

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.setErrorHandler<FastifyError>((err, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply
        .code(400)
        .type('application/problem+json')
        .send({
          ...problem(400, 'validation_failed', 'The request is not valid'),
          errors: err.validation.map((issue) => ({
            path: issue.instancePath || '/',
            message: issue.message ?? 'invalid',
          })),
        });
    }
    const status =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500
        ? err.statusCode
        : 500;
    if (status >= 500) request.log.error({ err }, 'unhandled error');
    return reply
      .code(status)
      .type('application/problem+json')
      .send(
        problem(
          status,
          status === 500 ? 'internal_error' : 'bad_request',
          status === 500 ? 'Internal error' : err.message,
        ),
      );
  });

  await app.register(rateLimit, {
    global: false,
    keyGenerator: (request) => clientIp(request.headers, request.ip),
    errorResponseBuilder: (_request, context) => ({
      ...problem(429, 'rate_limited', `Too many requests. Retry in ${Math.ceil(context.ttl / 1000)}s.`),
      statusCode: 429,
    }),
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Payment Service',
        version: '1.0.0',
        description:
          'Simulated card and QR payments with idempotency and a transactional outbox to the ledger and ticket services.',
      },
      components: {
        securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/api/payments/docs' });

  const registry = new PaymentMethodRegistry([
    new CardHandler(),
    new QrHandler(config.QR_SETTLE_SECONDS, config.QR_PAYEE),
  ]);
  const tickets = new TicketClient({
    baseUrl: config.TICKET_SERVICE_URL,
    clientId: config.TICKET_SERVICE_CLIENT_ID,
    clientSecret: config.TICKET_SERVICE_CLIENT_SECRET,
  });
  const ledger = new LedgerClient({
    baseUrl: config.LEDGER_SERVICE_URL,
    clientId: config.LEDGER_SERVICE_CLIENT_ID,
    clientSecret: config.LEDGER_SERVICE_CLIENT_SECRET,
  });
  const service = new PaymentService({
    db,
    tickets,
    registry,
    clock,
    hmacKey: config.IDEMPOTENCY_HMAC_KEY,
    onSucceeded: options.onSucceeded ?? (() => undefined),
    log,
  });
  const dispatcher = new OutboxDispatcher(db, tickets, ledger, clock, log);

  app.get('/healthz', { schema: { hide: true } }, async () => ({ status: 'ok' }));
  app.get('/readyz', { schema: { hide: true } }, async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'database unavailable' });
    }
  });

  await registerRoutes(app, {
    db,
    service,
    registry,
    apiKeyGuard: apiKeyGuard(config.PUBLIC_API_KEYS),
    adminGuard: await adminGuardFactory(config.ADMIN_JWT_PUBLIC_KEY),
  });

  return { app, service, dispatcher, tickets, ledger };
}
