import express, { type Express } from 'express';

import type { Logger } from '../../shared/logger.js';

import type { ServiceMetrics } from '../observability/metrics.js';

import type { BoundRoute } from './route.js';

import { buildOpenApiDocument } from './openapi-document.js';

import { apiRoutes, PROMOTER_SERVICE_API_INFO } from './routes/index.js';
import { platformRoutes } from './routes/platform.routes.js';

import { identify, rejectAllTokens, type Listener, type TokenVerifier } from './auth.js';

import { errorHandler, notFoundHandler } from './problem.js';

import { requestId } from './request-id.js';

export interface ReadinessCheck {
  name: string;
  check: () => Promise<void>;
}

export interface AppDeps {
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
  verifier?: TokenVerifier;
  listener?: Listener;
  /** When given, every request is recorded and `GET /metrics` is served. */
  metrics?: ServiceMetrics;
  /** Feature routes, each a documented definition bound to its handler (so /openapi.json matches). */
  routes?: BoundRoute[];
  /** Extra plain routes, for tests only (mounted before the 404/error handlers). */
  registerRoutes?: (app: Express) => void;
}

export function createApp(deps: AppDeps): Express {
  const {
    logger,
    readinessChecks = [],
    verifier = rejectAllTokens,
    listener = 'public',
    metrics,
    routes = [],
    registerRoutes,
  } = deps;
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(express.json());
  app.use(identify({ verifier, listener, logger }));

  app.use((req, res, next) => {
    const log = logger.child({ requestId: res.locals.requestId as string });
    res.locals.logger = log;
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : req.path;
      metrics?.observeHttpRequest(req.method, route, res.statusCode, ms / 1000);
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

  if (metrics) {
    app.get('/metrics', async (_req, res) => {
      const { contentType, body } = await metrics.render();
      res.set('Content-Type', contentType).send(body);
    });
  }

  const openApiDocument = buildOpenApiDocument(
    [...platformRoutes, ...apiRoutes],
    PROMOTER_SERVICE_API_INFO,
  );
  app.get('/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });

  for (const { definition, handler } of routes) {
    app[definition.method](definition.path, ...handler);
  }
  registerRoutes?.(app);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
