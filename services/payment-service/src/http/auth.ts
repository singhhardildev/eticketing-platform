import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { importSPKI, jwtVerify } from 'jose';
import { problem } from './problem.js';

export const SESSION_COOKIE = 'admin_session';
const JWT_ISSUER = 'eticketing-ticket-service';
const JWT_AUDIENCE = 'eticketing-admin';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Stable, non-reversible client id for a publishable key (used to scope idempotency keys). */
export function clientIdForKey(key: string): string {
  return `pk_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

/**
 * Publishable API key check for the public endpoints. The key ships in the browser, so it identifies
 * the calling app rather than proving anything; server-side pricing, idempotency and rate limits do that.
 */
export function apiKeyGuard(keys: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const provided = request.headers['x-api-key'];
    const value = typeof provided === 'string' ? provided : '';
    let ok = false;
    for (const key of keys) ok = (value.length > 0 && safeEqual(value, key)) || ok;
    if (!ok) {
      return reply
        .code(401)
        .type('application/problem+json')
        .send(problem(401, 'invalid_api_key', 'Missing or invalid API key'));
    }
    request.clientId = clientIdForKey(value);
    return undefined;
  };
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

/**
 * Backoffice guard: verifies the ES256 session JWT issued by the ticket service, using only its public key.
 * This service can check a session but can never mint one.
 */
export async function adminGuardFactory(publicKeyPem: string) {
  const key = await importSPKI(publicKeyPem, 'ES256');
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          algorithms: ['ES256'],
          clockTolerance: 30,
        });
        if (payload.role === 'admin') {
          request.adminEmail = typeof payload.email === 'string' ? payload.email : 'admin';
          return undefined;
        }
      } catch {
        // fall through to 401
      }
    }
    return reply
      .code(401)
      .type('application/problem+json')
      .send(problem(401, 'unauthenticated', 'Sign in to the backoffice first'));
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    clientId?: string;
    adminEmail?: string;
  }
}
