import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../generated/prisma/client.js';

import { PrismaPromoterRepository } from '../adapters/db/prisma-promoter-repository.js';
import { createApp } from '../adapters/http/app.js';
import { createPromotersRouter } from '../adapters/http/promoters-router.js';
import { RegisterPromoter } from '../application/commands/register-promoter.js';
import { UpdatePromoterProfile } from '../application/commands/update-promoter-profile.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

const config = loadConfig();
const logger = createLogger(config);

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.DATABASE_URL ?? '' }),
});
const promoterRepository = new PrismaPromoterRepository(prisma);
const registerPromoter = new RegisterPromoter(promoterRepository);
const updatePromoterProfile = new UpdatePromoterProfile(promoterRepository);

const app = createApp({
  logger,
  readinessChecks: [
    {
      name: 'database',
      check: async () => {
        await prisma.$queryRaw`SELECT 1`;
      },
    },
  ],
  registerRoutes: (expressApp) => {
    expressApp.use(
      '/promoters',
      createPromotersRouter({ registerPromoter, updatePromoterProfile }),
    );
  },
});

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
