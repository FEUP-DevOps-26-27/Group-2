import { createApp } from '../adapters/http/app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

const config = loadConfig();
const logger = createLogger(config);

const app = createApp({ logger, readinessChecks: [] });

const server = app.listen(config.PORT, (err?: Error) => {
  if (err) {
    logger.fatal({ err }, 'failed to start');
    process.exit(1);
  }
  logger.info({ port: config.PORT }, 'promoter-service listening');
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    logger.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  force.unref();
  server.close((err) => {
    if (err) {
      logger.error({ err }, 'error while closing server');
      process.exit(1);
    }
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
