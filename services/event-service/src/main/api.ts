import { createApp } from '../adapters/http/app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });

const app = createApp({
  logger,
  readinessChecks: [], // add DB / broker checks when those adapters exist
  exposeErrors: config.NODE_ENV !== 'production',
});

const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'event-service api listening');
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  const timer = setTimeout(() => {
    logger.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  timer.unref();
  server.close((err) => {
    process.exit(err ? 1 : 0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
