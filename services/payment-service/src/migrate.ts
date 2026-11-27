import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './db/client.js';

/** Applies pending SQL migrations from ./drizzle. Run by the Kubernetes init container and compose. */
const url = process.env.PAYMENTS_DB_URL;
if (!url) {
  console.error('PAYMENTS_DB_URL is required');
  process.exit(1);
}
const { db, pool } = createDb(url);
const folder = process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL('../drizzle', import.meta.url));
await migrate(db, { migrationsFolder: folder });
await pool.end();
console.log('payments database migrated');
