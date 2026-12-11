import express, { type Express, type Request, type Response } from 'express';
import type { ServiceMetrics } from '../observability/metrics.js';
import type { Logger } from '../../shared/logger.js';
import { identify, rejectAllTokens, type Listener, type TokenVerifier } from './auth.js';
import { errorHandler, notFoundHandler } from './problem.js';
import { requestId } from './request-id.js';
import { buildOpenApiDocument } from './openapi-document.js';
import { bind, isServiceOnly, type BoundRoute, type RouteDefinition } from './route.js';
import { apiRoutes, EVENT_SERVICE_API_INFO } from './routes/index.js';
import {
  liveRoute,
  metricsRoute,
  openApiRoute,
  platformRoutes,
  readyRoute,
} from './routes/platform.routes.js';

export interface ReadinessCheck {
  name: string;
  check: () => Promise<void>;
}

export interface AppDeps {
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
  /** Feature routes, each a definition bound to its handler (mounted before the 404/error handlers). */
  routes?: BoundRoute[];
  /** Every definition that may be mounted and is published in `/openapi.json`. */
  documentedRoutes?: readonly RouteDefinition[];
  /** Include error messages in 500 responses (never in production). */
  exposeErrors?: boolean;
  /** When given, every request is recorded and `GET /metrics` is served. */
  metrics?: ServiceMetrics;
  /**
   * Which listener this app serves. The public one (internet) accepts only bearer tokens and does
   * not mount service-only routes; the internal one (private network) serves every route and also
   * accepts `X-Service-Name`.
   */
  listener?: Listener;
  /** Verifies bearer tokens. Without one every token is refused (the worker has no user routes). */
  verifier?: TokenVerifier;
}

/**
 * Records the route template (`/events/:eventId`) the moment Express matches a route. Every route
 * is mounted on the app itself, so the template is the route's path. The router never resets
 * `req.route` after a fall-through or an error, so `clear` (after the routes) is what labels a
 * request no route handled as `unmatched`.
 */
const RouteTemplate = {
  KEY: 'routeTemplate',

  track(req: Request, res: Response): void {
    let matched: unknown;
    Object.defineProperty(req, 'route', {
      configurable: true,
      enumerable: true,
      get: () => matched,
      set: (route: { path?: unknown } | undefined) => {
        matched = route;
        if (route) res.locals[RouteTemplate.KEY] = String(route.path);
      },
    });
  },

  /** No route handled the request (404 from the fall-through): the shared bounded label. */
  clear(res: Response): void {
    delete res.locals[RouteTemplate.KEY];
  },

  of(res: Response): string {
    return (res.locals[RouteTemplate.KEY] as string | undefined) ?? 'unmatched';
  },
};

export function createApp(deps: AppDeps): Express {
  const {
    logger,
    readinessChecks = [],
    routes = [],
    documentedRoutes = apiRoutes,
    exposeErrors = false,
    metrics,
    listener = 'public',
    verifier = rejectAllTokens,
  } = deps;
  for (const { definition } of routes) {
    if (!documentedRoutes.includes(definition)) {
      throw new Error(
        `Route ${definition.method.toUpperCase()} ${definition.path} is not in the documented routes (src/adapters/http/routes/index.ts)`,
      );
    }
  }
  const unbound = documentedRoutes.filter((d) => !routes.some((r) => r.definition === d));
  if (unbound.length > 0) {
    logger.warn(
      { routes: unbound.map((d) => `${d.method.toUpperCase()} ${d.path}`) },
      'Documented routes are not bound to a handler: they are published but answer 404',
    );
  }
  const openApiDocument: Record<string, unknown> = {
    ...buildOpenApiDocument([...platformRoutes, ...documentedRoutes], EVENT_SERVICE_API_INFO),
  };
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(express.json());
  app.use((req, res, next) => {
    const log = logger.child({ requestId: res.locals['requestId'] as string });
    res.locals['logger'] = log;
    RouteTemplate.track(req, res);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      // Route template (never the raw URL) keeps label cardinality bounded.
      const route = RouteTemplate.of(res);
      metrics?.observeHttpRequest(req.method, route, res.statusCode, ms / 1000);
      // The level follows the outcome, so Loki's `level` label alone finds the failed requests.
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      log[level](
        { method: req.method, url: req.originalUrl, status: res.statusCode, ms },
        'request',
      );
    });
    next();
  });
  // After the request log, so a 401 for a bad token is logged and counted too.
  app.use(identify({ verifier, listener, logger }));

  const platform: BoundRoute[] = [
    bind(liveRoute, (_input, res) => {
      res.json({ status: 'ok' });
    }),
    bind(readyRoute, async (_input, res) => {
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
    }),
    bind(openApiRoute, (_input, res) => {
      res.json(openApiDocument);
    }),
  ];
  if (metrics) {
    platform.push(
      bind(metricsRoute, async (_input, res) => {
        const { contentType, body } = await metrics.render();
        res.type(contentType).send(body);
      }),
    );
  }

  for (const { definition, handler } of [...platform, ...routes]) {
    if (listener === 'public' && isServiceOnly(definition.auth)) continue;
    app[definition.method](definition.path, ...handler);
  }

  app.use((_req, res, next) => {
    RouteTemplate.clear(res);
    next();
  });
  app.use(notFoundHandler);
  app.use(errorHandler(logger, exposeErrors));
  return app;
}
