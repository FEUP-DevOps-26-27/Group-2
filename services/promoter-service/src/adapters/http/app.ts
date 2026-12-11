import express, { type Express } from 'express';
import type { Logger } from '../../shared/logger.js';
import { identify } from './auth.js';
import { errorHandler, notFoundHandler } from './problem.js';
import { requestId } from './request-id.js';

export interface ReadinessCheck {
  name: string;
  check: () => Promise<void>;
}

export interface AppDeps {
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
  /** Extension point: mount feature routers here (called before the 404/error handlers). */
  registerRoutes?: (app: Express) => void;
}

export function createApp(deps: AppDeps): Express {
  const { logger, readinessChecks = [], registerRoutes } = deps;
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(express.json());
  app.use(identify);
  app.use((req, res, next) => {
    const log = logger.child({ requestId: res.locals.requestId as string });
    res.locals.logger = log;
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      log.info({ method: req.method, url: req.originalUrl, status: res.statusCode, ms }, 'request');
    });
    next();
  });

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health/ready', async (_req, res) => {
    const results = await Promise.all(
      readinessChecks.map(async ({ name, check }) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch {
          return [name, 'failed'] as const;
        }
      }),
    );
    const checks = Object.fromEntries(results);
    const failing = results.filter(([, s]) => s === 'failed').map(([n]) => n);
    if (failing.length > 0) {
      res.status(503).json({ status: 'unavailable', failing, checks });
      return;
    }
    res.json({ status: 'ok', checks });
  });

  // Mount feature routers here (e.g. app.use('/promoters', promotersRouter)).
  registerRoutes?.(app);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
