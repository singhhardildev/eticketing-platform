import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';

export type ServiceCredentials = { baseUrl: string; clientId: string; clientSecret: string };

/** A failed call to another service. `retryable` tells the outbox whether trying again can help. */
export class UpstreamError extends Error {
  constructor(
    readonly service: string,
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }

  /** Network errors, timeouts, 5xx, 408 and 429 are worth retrying; other 4xx mean the request itself is wrong. */
  get retryable(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 408 || this.status === 429;
  }
}

const problemSchema = z.object({ code: z.string().optional(), title: z.string().optional() }).loose();

/**
 * Signs `METHOD \n path?query \n unix-seconds \n sha256(body)` with HMAC-SHA256.
 * The receiving service recomputes it, so the secret never travels and the body cannot be altered.
 */
export function sign(
  secret: string,
  method: string,
  pathAndQuery: string,
  timestamp: string,
  body: string,
): string {
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  const canonical = [method.toUpperCase(), pathAndQuery, timestamp, bodyHash].join('\n');
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

export async function signedFetch<T extends z.ZodType>(
  service: string,
  creds: ServiceCredentials,
  method: 'GET' | 'POST',
  path: string,
  responseSchema: T,
  options: { body?: string; requestId?: string; timeoutMs?: number } = {},
): Promise<z.output<T>> {
  const url = new URL(path, creds.baseUrl);
  const body = options.body ?? '';
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = {
    'x-client-id': creds.clientId,
    'x-timestamp': timestamp,
    'x-signature': sign(creds.clientSecret, method, url.pathname + url.search, timestamp, body),
    accept: 'application/json',
  };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.requestId) headers['x-request-id'] = options.requestId;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: options.body,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new UpstreamError(service, 0, 'unreachable', `${service} unreachable: ${reason}`);
  }

  const text = await res.text();
  if (!res.ok) {
    let code = `http_${res.status}`;
    let title = res.statusText;
    try {
      const problem = problemSchema.safeParse(JSON.parse(text));
      if (problem.success) {
        code = problem.data.code ?? code;
        title = problem.data.title ?? title;
      }
    } catch {
      // Not JSON; keep the HTTP status as the code.
    }
    throw new UpstreamError(
      service,
      res.status,
      code,
      `${service} ${method} ${url.pathname} -> ${res.status} ${title}`,
    );
  }

  const parsed = responseSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new UpstreamError(service, 502, 'bad_response', `${service} returned an unexpected response shape`);
  }
  return parsed.data;
}
