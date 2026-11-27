import { randomInt } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

// Crockford base32: no I, L, O or U, so references are easy to read out over the phone.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Time-ordered UUID (v7): unique without coordination and sorts by creation time in indexes. */
export function newId(): string {
  return uuidv7();
}

function randomCode(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET.charAt(randomInt(ALPHABET.length));
  return out;
}

/** Customer-facing payment reference, e.g. PAY-20261127-7K3F9QXM. */
export function paymentReference(now: Date): string {
  const day = now.toISOString().slice(0, 10).replaceAll('-', '');
  return `PAY-${day}-${randomCode(8)}`;
}
