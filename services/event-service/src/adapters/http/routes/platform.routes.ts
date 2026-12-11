import { z } from 'zod';
import { defineRoute, jsonResponse } from '../route.js';

const checkSchema = z.object({
  name: z.string(),
  status: z.enum(['ok', 'failed']),
  error: z.string().optional(),
});

const readySchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.array(checkSchema),
});

export const liveRoute = defineRoute({
  operationId: 'getLive',
  method: 'get',
  path: '/health/live',
  summary: 'Liveness probe',
  tags: ['Platform'],
  auth: 'public',
  responses: { 200: jsonResponse(z.object({ status: z.literal('ok') }), 'The process is alive.') },
});

export const readyRoute = defineRoute({
  operationId: 'getReady',
  method: 'get',
  path: '/health/ready',
  summary: 'Readiness probe',
  tags: ['Platform'],
  auth: 'public',
  responses: {
    200: jsonResponse(readySchema, 'Every readiness check passed.'),
    503: jsonResponse(readySchema, 'At least one readiness check failed.'),
  },
});

export const metricsRoute = defineRoute({
  operationId: 'getMetrics',
  method: 'get',
  path: '/metrics',
  summary: 'Prometheus metrics',
  tags: ['Platform'],
  auth: 'public',
  responses: {
    200: {
      description: 'Metrics in the Prometheus exposition format.',
      content: { mediaType: 'text/plain', schema: z.string() },
    },
  },
});

export const openApiRoute = defineRoute({
  operationId: 'getOpenApiDocument',
  method: 'get',
  path: '/openapi.json',
  summary: 'OpenAPI document of this service',
  tags: ['Platform'],
  auth: 'public',
  responses: {
    200: jsonResponse(z.record(z.string(), z.unknown()), 'The OpenAPI 3.1 document.'),
  },
});

export const platformRoutes = [liveRoute, readyRoute, metricsRoute, openApiRoute];
