import express, { type Express } from 'express';
import type { ServiceMetrics } from '../observability/metrics.js';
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
  /** Include error messages in 500 responses (never in production). */
  exposeErrors?: boolean;
  /** When given, every request is recorded and `GET /metrics` is served. */
  metrics?: ServiceMetrics;
}

export function createApp(deps: AppDeps): Express {
  const { logger, readinessChecks = [], registerRoutes, exposeErrors = false, metrics } = deps;
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(identify);
  app.use(express.json());
  app.use((req, res, next) => {
    const log = logger.child({ requestId: res.locals['requestId'] as string });
    res.locals['logger'] = log;
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      // Route template (never the raw URL) keeps label cardinality bounded; read at finish time.
      const route = req.route ? req.baseUrl + String(req.route.path) : 'unmatched';
      metrics?.observeHttpRequest(req.method, route, res.statusCode, ms / 1000);
      log.info({ method: req.method, url: req.originalUrl, status: res.statusCode, ms }, 'request');
    });
    next();
  });

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health/ready', async (_req, res) => {
    const checks = await Promise.all(
      readinessChecks.map(async ({ name, check }) => {
        try {
          await check();
          return { name, status: 'ok' as const };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          return { name, status: 'failed' as const, error };
        }
      }),
    );
    const ok = checks.every((c) => c.status === 'ok');
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable', checks });
  });

  if (metrics) {
    app.get('/metrics', async (_req, res) => {
      const { contentType, body } = await metrics.render();
      res.type(contentType).send(body);
    });
  }

  // Mount feature routers here (e.g. app.use('/events', eventsRouter)).
  registerRoutes?.(app);

  app.use(notFoundHandler);
  app.use(errorHandler(logger, exposeErrors));
  return app;
}
