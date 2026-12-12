import type { Server } from 'node:http';
import { createJwtVerifier } from '@group2/auth';

import { createPrismaClient, databaseReadinessCheck } from '../adapters/db/prisma-client.js';
import { PrismaPromoterRepository } from '../adapters/db/prisma-promoter-repository.js';

import { createApp } from '../adapters/http/app.js';

import { ServiceMetrics } from '../adapters/observability/metrics.js';

import { createPromotersRouter } from '../adapters/http/promoters-router.js';

import { RegisterPromoter } from '../application/commands/register-promoter.js';
import { UpdatePromoterProfile } from '../application/commands/update-promoter-profile.js';
import { GetPromoterProfile } from '../application/queries/get-promoter-profile.js';
import { GetTaxId } from '../application/queries/get-tax-id.js';

import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });
const metrics = new ServiceMetrics();

const prisma = createPrismaClient(config.DATABASE_URL);
const promoterRepository = new PrismaPromoterRepository(prisma);

const registerPromoter = new RegisterPromoter(promoterRepository);
const updatePromoterProfile = new UpdatePromoterProfile(promoterRepository);
const getPromoterProfile = new GetPromoterProfile(promoterRepository);
const getTaxId = new GetTaxId(promoterRepository);

const verifier = createJwtVerifier({ issuer: config.JWT_ISSUER });

const appDeps = {
  logger,
  readinessChecks: [databaseReadinessCheck(prisma)],
  verifier,
  metrics,
  registerRoutes: (expressApp: import('express').Express) => {
    expressApp.use(
      '/promoters',
      createPromotersRouter({
        registerPromoter,
        updatePromoterProfile,
        getPromoterProfile,
        getTaxId,
      }),
    );
  },
};

const publicServer = createApp({ ...appDeps, listener: 'public' }).listen(
  config.PORT,
  () => {
    logger.info({ port: config.PORT }, 'promoter-service listening');
  }
);

const internalServer = createApp({ ...appDeps, listener: 'internal' }).listen(
  config.INTERNAL_PORT,
  () => {
    logger.info({ port: config.INTERNAL_PORT }, 'promoter-service internal api listening');
  },
);

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    logger.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  force.unref();
  Promise.all([closeServer(publicServer), closeServer(internalServer)])
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      logger.error({ err }, 'error while closing servers');
      process.exit(1);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
