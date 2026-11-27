import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { settleDueQrPayments } from './workers/qr-settler.js';
import { WorkerLoop } from './workers/loop.js';

const config = loadConfig();
const { db, pool } = createDb(config.PAYMENTS_DB_URL);

// A successful payment wakes the outbox worker at once instead of waiting for the next poll.
const wake: { outbox: () => void } = { outbox: () => undefined };
const { app, dispatcher } = await buildApp(config, db, { onSucceeded: () => wake.outbox() });

const outboxLoop = new WorkerLoop(
  'outbox',
  config.WORKER_POLL_MS,
  async () => {
    // Drain in batches until nothing is due.
    for (;;) {
      const stats = await dispatcher.dispatchDue(20);
      if (stats.delivered + stats.retried + stats.dead < 20) return;
    }
  },
  app.log,
);
const settlerLoop = new WorkerLoop(
  'qr-settler',
  config.WORKER_POLL_MS,
  async () => {
    const settled = await settleDueQrPayments(db, new Date());
    if (settled > 0) {
      app.log.info({ settled }, 'QR payments settled');
      outboxLoop.kick();
    }
  },
  app.log,
);

wake.outbox = () => outboxLoop.kick();

await app.listen({ host: '0.0.0.0', port: config.PORT });
outboxLoop.start();
settlerLoop.start();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await Promise.all([outboxLoop.stop(), settlerLoop.stop()]);
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
