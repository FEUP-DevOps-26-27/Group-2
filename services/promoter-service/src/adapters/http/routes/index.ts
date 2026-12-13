import type { ApiInfo } from '../openapi-document.js';
import type { RouteDefinition } from '../route.js';
import { promoterRouteDefinitions } from './promoters.routes.js';

export const PROMOTER_SERVICE_API_INFO: ApiInfo = {
  title: 'Promoter Service API',
  version: '0.1.0',
  description: 'Manages promoter registration, profiles, and tax IDs.',
};

export const apiRoutes: readonly RouteDefinition[] = [...promoterRouteDefinitions];
