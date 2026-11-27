import { z } from 'zod';
import { type InitiateResult, type PaymentContext, PaymentMethodHandler } from './handler.js';

/** Luhn (mod 10) checksum, the check every card number carries. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function normaliseCardNumber(input: string): string {
  return input.replace(/[\s-]/g, '');
}

export function cardBrand(digits: string): string {
  if (/^4/.test(digits)) return 'VISA';
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(digits)) return 'MASTERCARD';
  if (/^3[47]/.test(digits)) return 'AMEX';
  if (/^(6011|65|64[4-9])/.test(digits)) return 'DISCOVER';
  if (/^35(2[89]|[3-8]\d)/.test(digits)) return 'JCB';
  if (/^(60|65|81|82|508)/.test(digits)) return 'RUPAY';
  return 'CARD';
}

/** A card is usable through the last day of its expiry month. */
export function isExpired(expMonth: number, expYear: number, now: Date): boolean {
  const firstDayAfterExpiry = Date.UTC(expYear, expMonth, 1);
  return now.getTime() >= firstDayAfterExpiry;
}

export const cardDetailsSchema = z
  .object({
    number: z
      .string()
      .min(12)
      .max(23)
      .regex(/^[\d\s-]+$/, 'Card number may only contain digits, spaces and dashes')
      .describe('Card number. Any number that passes the Luhn check is accepted.'),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int().min(2000).max(2100),
    cvc: z.string().regex(/^\d{3,4}$/, 'CVC must be 3 or 4 digits'),
    holderName: z.string().trim().min(2).max(100),
  })
  .superRefine((card, ctx) => {
    const digits = normaliseCardNumber(card.number);
    if (!/^\d{12,19}$/.test(digits) || !luhnValid(digits)) {
      ctx.addIssue({ code: 'custom', path: ['number'], message: 'Card number is not valid' });
      return;
    }
    if (isExpired(card.expMonth, card.expYear, new Date())) {
      ctx.addIssue({ code: 'custom', path: ['expYear'], message: 'Card has expired' });
    }
    const amex = cardBrand(digits) === 'AMEX';
    if (amex !== (card.cvc.length === 4)) {
      ctx.addIssue({
        code: 'custom',
        path: ['cvc'],
        message: amex ? 'AMEX cards use a 4-digit CVC' : 'CVC must be 3 digits',
      });
    }
  });

/**
 * Card payments (Visa, Mastercard and the rest). Simulated: a valid card always succeeds immediately.
 * Only the brand, the last four digits and the expiry are kept; the full number and CVC are dropped here.
 */
export class CardHandler extends PaymentMethodHandler<typeof cardDetailsSchema> {
  readonly method = 'CARD';
  readonly displayName = 'Credit / debit card';
  readonly detailsSchema = cardDetailsSchema;

  protected start(card: z.output<typeof cardDetailsSchema>, _ctx: PaymentContext): InitiateResult {
    const digits = normaliseCardNumber(card.number);
    return {
      kind: 'succeeded',
      details: {
        type: 'CARD',
        brand: cardBrand(digits),
        last4: digits.slice(-4),
        expMonth: card.expMonth,
        expYear: card.expYear,
      },
    };
  }
}
