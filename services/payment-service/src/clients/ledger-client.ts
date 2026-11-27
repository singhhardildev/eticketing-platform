import { z } from 'zod';
import { type ServiceCredentials, signedFetch } from './signed-fetch.js';

const postedEntrySchema = z.object({ id: z.uuid(), seq: z.number().int() }).loose();

export class LedgerClient {
  constructor(private readonly creds: ServiceCredentials) {}

  /** Idempotent on the payment id (`sourceRef`): posting twice returns the first entry. */
  postEntry(body: string) {
    return signedFetch('ledger-service', this.creds, 'POST', '/internal/journal-entries', postedEntrySchema, {
      body,
    });
  }
}
