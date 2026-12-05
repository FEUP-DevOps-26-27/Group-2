import type { Express } from 'express';
import { createPrismaClient, databaseReadinessCheck } from '../adapters/db/prisma-client.js';
import { PrismaEventRepository } from '../adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../adapters/db/prisma-unit-of-work.js';
import { createApp } from '../adapters/http/app.js';
import { IntegrationEventMapper } from '../application/integration-events.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

// Composition root: builds the adapters, hands them to the use cases, mounts the routers.

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });

const prisma = createPrismaClient(config.DATABASE_URL);
const events = new PrismaEventRepository(prisma); // queries (reads outside a transaction)
const unitOfWork = new PrismaUnitOfWork(prisma); // commands (event + outbox in one transaction)
const integrationEvents = new IntegrationEventMapper();

function registerRoutes(app: Express): void {
  // Mount each feature router here, built from the use cases it needs, e.g.
  //   app.use(eventsRouter({ createEvent: new CreateEvent(unitOfWork, integrationEvents), ... }));
  void app;
  void events;
  void unitOfWork;
  void integrationEvents;
}

const app = createApp({
  logger,
  readinessChecks: [databaseReadinessCheck(prisma)],
  registerRoutes,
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
    void prisma.$disconnect().finally(() => process.exit(err ? 1 : 0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
