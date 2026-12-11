import type { ApiInfo } from '../openapi-document.js';
import type { RouteDefinition } from '../route.js';
import { eventsRouteDefinitions } from './events.routes.js';

export const EVENT_SERVICE_API_INFO: ApiInfo = {
  title: 'Event Management Service API',
  version: '0.1.0',
  description: 'HTTP API of the Event Management Service (Group 2).',
};

/**
 * Every documented, feature route definition. Feature authors add their `<feature>.routes.ts`
 * definitions here; `createApp` refuses to mount a route that is not listed.
 */
export const apiRoutes: RouteDefinition[] = [...eventsRouteDefinitions];
