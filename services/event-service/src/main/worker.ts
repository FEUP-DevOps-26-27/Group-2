import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

// Placeholder worker process. It will run three jobs (design sections 7 and 8):
//   1. Outbox relay: publishes pending outbox rows to the broker.
//   2. "Event Ends" scheduled job: completes events whose end date has passed.
//   3. BookingCancelled consumer: idempotent handling via the processed_message table.
// Only ONE worker replica must run (the scheduled job and relay are not safe to run concurrently).

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });

logger.info('event-service worker started (no jobs registered yet)');

const keepAlive = setInterval(() => {
  // no-op: keeps the process alive until real jobs are registered
}, 60_000);

function shutdown(signal: string): void {
  logger.info({ signal }, 'worker shutting down');
  clearInterval(keepAlive);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
