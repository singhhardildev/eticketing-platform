import { z } from 'zod';
import {
  availabilitySchema,
  chainVerificationSchema,
  journalEntrySchema,
  orderSchema,
  outboxMessageSchema,
  pageOf,
  paymentMethodSchema,
  paymentSchema,
  problemSchema,
  ticketTypeSchema,
  trialBalanceSchema,
} from './types';

/** An RFC 7807 problem returned by any of the services. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const apiKey = window.__ETK_CONFIG__?.apiKey ?? '';

function readCookie(name: string): string {
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

type Options = { method?: 'GET' | 'POST'; body?: object; idempotencyKey?: string; admin?: boolean };

async function send(path: string, options: Options): Promise<Response> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (!options.admin) headers['x-api-key'] = apiKey;
  if (options.body) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  if (options.admin && options.method === 'POST') headers['x-csrf-token'] = readCookie('csrf_token');

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin',
      // Never leave the page waiting forever on a request that will not answer.
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(
      0,
      'network_error',
      'Could not reach the server. Check your connection and try again.',
    );
  }
  if (!res.ok) {
    const parsed = problemSchema.safeParse(await res.json().catch(() => ({})));
    const p = parsed.success ? parsed.data : {};
    throw new ApiError(
      res.status,
      p.code ?? `http_${res.status}`,
      p.title ?? `The request failed (HTTP ${res.status}). Please try again.`,
      p.detail,
    );
  }
  return res;
}

async function request<S extends z.ZodType>(
  schema: S,
  path: string,
  options: Options = {},
): Promise<z.output<S>> {
  const res = await send(path, options);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    throw new ApiError(
      res.status,
      'unexpected_response',
      'The server sent a response this page does not understand.',
    );
  }
  return parsed.data;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

export const api = {
  ticketTypes: () => request(z.array(ticketTypeSchema), '/api/tickets/ticket-types'),
  createOrder: (items: { code: string; quantity: number }[], idempotencyKey: string) =>
    request(orderSchema, '/api/tickets/orders', { method: 'POST', body: { items }, idempotencyKey }),
  order: (id: string) => request(orderSchema, `/api/tickets/orders/${id}`),
  paymentMethods: () => request(z.array(paymentMethodSchema), '/api/payments/methods'),
  pay: (body: { orderId: string; method: string; details: object }, idempotencyKey: string) =>
    request(paymentSchema, '/api/payments', { method: 'POST', body, idempotencyKey }),
  payment: (id: string) => request(paymentSchema, `/api/payments/${id}`),

  login: (email: string, password: string) =>
    request(z.object({ email: z.string() }), '/api/auth/login', {
      method: 'POST',
      body: { email, password },
      admin: true,
    }),
  logout: async () => {
    await send('/api/auth/logout', { method: 'POST', admin: true });
  },
  me: () => request(z.object({ email: z.string() }), '/api/auth/me', { admin: true }),

  admin: {
    transactions: (page: number, status?: string) =>
      request(
        pageOf(paymentSchema),
        `/api/payments/admin/transactions${query({ page, pageSize: 15, status })}`,
        {
          admin: true,
        },
      ),
    outbox: (page: number, state?: string) =>
      request(
        pageOf(outboxMessageSchema),
        `/api/payments/admin/outbox${query({ page, pageSize: 15, state })}`,
        {
          admin: true,
        },
      ),
    orders: (page: number, status?: string) =>
      request(pageOf(orderSchema), `/api/tickets/admin/orders${query({ page, pageSize: 15, status })}`, {
        admin: true,
      }),
    availability: () =>
      request(z.array(availabilitySchema), '/api/tickets/admin/availability', { admin: true }),
    entries: (page: number, orderId?: string) =>
      request(
        pageOf(journalEntrySchema),
        `/api/ledger/admin/entries${query({ page, pageSize: 10, orderId })}`,
        {
          admin: true,
        },
      ),
    trialBalance: () => request(trialBalanceSchema, '/api/ledger/admin/trial-balance', { admin: true }),
    verify: () => request(chainVerificationSchema, '/api/ledger/admin/verify', { admin: true }),
  },
};
