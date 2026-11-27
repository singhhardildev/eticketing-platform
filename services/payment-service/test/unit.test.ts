import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { sign } from '@/clients/signed-fetch.js';
import { canonicalJson } from '@/json.js';
import { cardBrand, CardHandler, cardDetailsSchema, isExpired, luhnValid } from '@/payment-methods/card.js';
import { type InitiateResult, type PaymentContext, PaymentMethodHandler } from '@/payment-methods/handler.js';
import { QrHandler } from '@/payment-methods/qr.js';
import { PaymentMethodRegistry } from '@/payment-methods/registry.js';
import { paymentReference } from '@/payments/ids.js';
import { backoffMs } from '@/workers/outbox-dispatcher.js';

const nextYear = new Date().getUTCFullYear() + 1;
const ctx: PaymentContext = {
  paymentId: '0190f0f0-0000-7000-8000-000000000001',
  orderId: '0190f0f0-0000-7000-8000-000000000002',
  orderNumber: 'ET-20261127-ABC123',
  amountMinor: 70000,
  currency: 'AED',
  now: new Date('2026-11-27T10:00:00Z'),
};

describe('luhn', () => {
  it.each([
    '4242424242424242',
    '5555555555554444',
    '378282246310005',
    '6011111111111117',
    '4111111111111111',
  ])('accepts valid number %s', (n) => expect(luhnValid(n)).toBe(true));
  it.each(['4242424242424241', '1234567812345678', '', 'abcd', '0000000000000001'])('rejects %s', (n) =>
    expect(luhnValid(n)).toBe(false),
  );
});

describe('card brand and expiry', () => {
  it('detects brands', () => {
    expect(cardBrand('4242424242424242')).toBe('VISA');
    expect(cardBrand('5555555555554444')).toBe('MASTERCARD');
    expect(cardBrand('2223003122003222')).toBe('MASTERCARD');
    expect(cardBrand('378282246310005')).toBe('AMEX');
    expect(cardBrand('6011111111111117')).toBe('DISCOVER');
  });
  it('treats a card as valid through the last day of its expiry month', () => {
    expect(isExpired(11, 2026, new Date('2026-11-30T23:59:59Z'))).toBe(false);
    expect(isExpired(11, 2026, new Date('2026-12-01T00:00:00Z'))).toBe(true);
    expect(isExpired(12, 2026, new Date('2026-12-31T12:00:00Z'))).toBe(false);
  });
});

describe('card details schema', () => {
  const valid = {
    number: '4242 4242 4242 4242',
    expMonth: 12,
    expYear: nextYear,
    cvc: '123',
    holderName: 'Test User',
  };
  it('accepts a valid card with spaces', () => expect(cardDetailsSchema.safeParse(valid).success).toBe(true));
  it('rejects a bad checksum', () =>
    expect(cardDetailsSchema.safeParse({ ...valid, number: '4242424242424241' }).success).toBe(false));
  it('rejects an expired card', () =>
    expect(cardDetailsSchema.safeParse({ ...valid, expYear: 2020 }).success).toBe(false));
  it('needs 4 CVC digits for AMEX and 3 for others', () => {
    expect(cardDetailsSchema.safeParse({ ...valid, cvc: '1234' }).success).toBe(false);
    expect(cardDetailsSchema.safeParse({ ...valid, number: '378282246310005', cvc: '123' }).success).toBe(
      false,
    );
    expect(cardDetailsSchema.safeParse({ ...valid, number: '378282246310005', cvc: '1234' }).success).toBe(
      true,
    );
  });
});

describe('card handler', () => {
  it('succeeds at once and keeps only brand, last 4 and expiry', () => {
    const result = new CardHandler().initiate(
      { number: '5555-5555-5555-4444', expMonth: 1, expYear: nextYear, cvc: '999', holderName: 'Jane Doe' },
      ctx,
    );
    expect(result.kind).toBe('succeeded');
    expect(result.details).toEqual({
      type: 'CARD',
      brand: 'MASTERCARD',
      last4: '4444',
      expMonth: 1,
      expYear: nextYear,
    });
    expect(JSON.stringify(result)).not.toContain('5555555555554444');
    expect(JSON.stringify(result)).not.toContain('999');
  });
});

describe('QR handler', () => {
  it('is pending and settles 8 seconds later with a UPI payload for the order amount', () => {
    const result = new QrHandler(8, 'shop@demo').initiate({ scheme: 'UPI' }, ctx);
    expect(result.kind).toBe('pending');
    if (result.kind !== 'pending' || result.details.type !== 'QR')
      throw new Error('expected a pending QR payment');
    expect(result.settlesAt.getTime() - ctx.now.getTime()).toBe(8000);
    expect(result.details.payload).toContain('upi://pay?');
    expect(result.details.payload).toContain('am=700.00');
    expect(result.details.payload).toContain('tr=ET-20261127-ABC123');
  });
});

describe('payment method registry', () => {
  class WalletHandler extends PaymentMethodHandler<z.ZodObject<{ walletId: z.ZodString }>> {
    readonly method = 'WALLET';
    readonly displayName = 'Wallet';
    readonly detailsSchema = z.object({ walletId: z.string().min(3) });
    protected start(details: { walletId: string }): InitiateResult {
      return { kind: 'succeeded', details: { type: 'QR', scheme: 'WALLET', payload: details.walletId } };
    }
  }

  it('accepts a new method without changes anywhere else', () => {
    const registry = new PaymentMethodRegistry([
      new CardHandler(),
      new QrHandler(8, 'x@y'),
      new WalletHandler(),
    ]);
    expect(registry.list().map((h) => h.method)).toEqual(['CARD', 'QR', 'WALLET']);
    const schema = registry.requestSchema();
    expect(
      schema.safeParse({ orderId: ctx.orderId, method: 'WALLET', details: { walletId: 'w-123' } }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ orderId: ctx.orderId, method: 'WALLET', details: { walletId: '' } }).success,
    ).toBe(false);
    expect(schema.safeParse({ orderId: ctx.orderId, method: 'CRYPTO', details: {} }).success).toBe(false);
  });

  it('refuses duplicate methods', () => {
    expect(() => new PaymentMethodRegistry([new CardHandler(), new CardHandler()])).toThrow(/twice/);
  });

  it('strips client-supplied amounts from the request', () => {
    const parsed = new PaymentMethodRegistry([new QrHandler(8, 'x@y')])
      .requestSchema()
      .parse({ orderId: ctx.orderId, method: 'QR', details: { scheme: 'UPI' }, amountMinor: 1 });
    expect(parsed).not.toHaveProperty('amountMinor');
  });
});

describe('helpers', () => {
  it('builds references like PAY-YYYYMMDD-XXXXXXXX', () => {
    expect(paymentReference(new Date('2026-11-27T10:00:00Z'))).toMatch(
      /^PAY-20261127-[0-9A-HJKMNP-TV-Z]{8}$/,
    );
  });
  it('backs off exponentially with a 5 minute cap', () => {
    const mid = () => 0.5;
    expect(backoffMs(1, mid)).toBe(2000);
    expect(backoffMs(3, mid)).toBe(8000);
    expect(backoffMs(20, mid)).toBe(300_000);
  });
  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
  });
  it('signs method, path, timestamp and body', () => {
    const a = sign('s'.repeat(32), 'POST', '/internal/x', '100', '{"a":1}');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(sign('s'.repeat(32), 'POST', '/internal/x', '100', '{"a":2}')).not.toBe(a);
    expect(sign('s'.repeat(32), 'POST', '/internal/y', '100', '{"a":1}')).not.toBe(a);
  });
});

describe('client ip', () => {
  it('prefers Cloudflare, then the gateway header, and ignores junk', async () => {
    const { clientIp } = await import('@/app.js');
    expect(clientIp({ 'cf-connecting-ip': '203.0.113.9', 'x-real-ip': '10.0.0.1' }, '1.1.1.1')).toBe(
      '203.0.113.9',
    );
    expect(clientIp({ 'x-real-ip': '198.51.100.7' }, '1.1.1.1')).toBe('198.51.100.7');
    expect(clientIp({ 'cf-connecting-ip': 'not-an-ip' }, '1.1.1.1')).toBe('1.1.1.1');
  });
});
