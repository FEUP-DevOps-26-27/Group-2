// Test helper: mounts plain Express handlers through createApp's `routes` (for tests of
// middleware and error mapping that do not need a real route definition).
import type { RequestHandler } from 'express';
import { createApp, type AppDeps } from '../../src/adapters/http/app.js';
import type { BoundRoute } from '../../src/adapters/http/route.js';

export function rawRoute(
  method: 'get' | 'post',
  path: string,
  ...handler: RequestHandler[]
): BoundRoute {
  return {
    definition: {
      operationId: `${method}${path}`,
      method,
      path,
      summary: path,
      tags: ['test'],
      auth: 'public',
      responses: { 200: { description: 'ok' } },
    },
    handler,
  };
}

export function appWith(
  deps: Omit<AppDeps, 'routes' | 'documentedRoutes'>,
  ...routes: BoundRoute[]
) {
  return createApp({ ...deps, routes, documentedRoutes: routes.map((r) => r.definition) });
}
