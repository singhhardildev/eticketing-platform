import { z } from 'zod';

const base64Pem = z
  .string()
  .min(1)
  .transform((value) => Buffer.from(value, 'base64').toString('utf8'))
  .refine((pem) => pem.includes('-----BEGIN PUBLIC KEY-----'), 'must be a base64-encoded PEM public key');

const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0),
);

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  PAYMENTS_DB_URL: z.string().min(1),
  PUBLIC_API_KEYS: csv.pipe(z.array(z.string().min(16)).min(1)),
  /** Keyed hash for idempotency request fingerprints (the request contains a card number). */
  IDEMPOTENCY_HMAC_KEY: z.string().min(32),
  TICKET_SERVICE_URL: z.url(),
  TICKET_SERVICE_CLIENT_ID: z.string().min(1),
  TICKET_SERVICE_CLIENT_SECRET: z.string().min(32),
  LEDGER_SERVICE_URL: z.url(),
  LEDGER_SERVICE_CLIENT_ID: z.string().min(1),
  LEDGER_SERVICE_CLIENT_SECRET: z.string().min(32),
  ADMIN_JWT_PUBLIC_KEY: base64Pem,
  QR_SETTLE_SECONDS: z.coerce.number().int().min(1).max(300).default(8),
  QR_PAYEE: z.string().min(3).default('eticketing@demo'),
  WORKER_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
});

export type Config = z.infer<typeof configSchema>;

/** Reads and validates the environment once at startup; a bad value stops the process. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
