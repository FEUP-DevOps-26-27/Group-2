import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildOpenApiDocument } from '../../../src/adapters/http/openapi-document.js';
import {
  defineRoute,
  jsonResponse,
  problemResponse,
  type RouteDefinition,
} from '../../../src/adapters/http/route.js';
import { queryInteger } from '../../../src/adapters/http/validate.js';

const info = { title: 'Event API', version: '1.2.3', description: 'Events' };
const eventIdParams = z.object({ eventId: z.string() });
const eventSchema = z.object({ id: z.string() });

const getEvent = defineRoute({
  operationId: 'getEvent',
  method: 'get',
  path: '/events/:eventId',
  summary: 'Get an event',
  description: 'Returns one event.',
  tags: ['Events'],
  auth: 'public',
  request: { params: eventIdParams },
  responses: { 200: jsonResponse(eventSchema, 'The event') },
});

const createEvent = defineRoute({
  operationId: 'createEvent',
  method: 'post',
  path: '/events',
  summary: 'Create',
  tags: ['Events'],
  auth: 'user',
  request: { body: z.object({ title: z.string() }) },
  responses: { 201: jsonResponse(eventSchema, 'Created') },
});

const base = (over: Partial<RouteDefinition>): RouteDefinition => ({
  operationId: 'op',
  method: 'get',
  path: '/x',
  summary: 's',
  tags: ['T'],
  auth: 'public',
  responses: { 200: { description: 'ok' } },
  ...over,
});

// Parsed JSON is untyped; the assertions below check the shape.
type Loose = ReturnType<typeof JSON.parse>;
const op = (doc: Loose, path: string, method: string): Loose => doc.paths[path][method];
/** Header parameters: inline ones by name, shared ones by their components `$ref`. */
const headerNames = (o: Loose): string[] =>
  (o.parameters ?? [])
    .filter((p: Loose) => p.in === 'header' || p.$ref)
    .map((p: Loose) => p.$ref ?? p.name);

describe('buildOpenApiDocument', () => {
  it('sets version and info', () => {
    const doc = buildOpenApiDocument([getEvent], info);
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject(info);
  });

  it('builds the operation with path params and a JSON response', () => {
    const o = op(buildOpenApiDocument([getEvent], info), '/events/{eventId}', 'get');
    expect(o).toMatchObject({
      operationId: 'getEvent',
      summary: 'Get an event',
      description: 'Returns one event.',
      tags: ['Events'],
    });
    expect(o.parameters).toContainEqual(
      expect.objectContaining({ in: 'path', name: 'eventId', required: true }),
    );
    expect(o.responses['200'].content['application/json']).toBeDefined();
  });

  it('documents the body as required JSON', () => {
    const o = op(buildOpenApiDocument([createEvent], info), '/events', 'post');
    expect(o.requestBody.required).toBe(true);
    expect(o.requestBody.content['application/json']).toBeDefined();
  });

  it('declares a bearer JWT scheme and the service-name header', () => {
    const doc = buildOpenApiDocument([getEvent], info);
    expect(doc.components?.securitySchemes).toEqual({
      bearerAuth: expect.objectContaining({
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      }),
      serviceName: expect.objectContaining({
        type: 'apiKey',
        in: 'header',
        name: 'X-Service-Name',
      }),
    });
    const bearer = doc.components?.securitySchemes?.['bearerAuth'] as Loose;
    expect(bearer.description).toMatch(/Users/);
    expect(bearer.description).toContain('dcn-event-platform');
    const service = doc.components?.securitySchemes?.['serviceName'] as Loose;
    expect(service.description).toMatch(/internal listener/);
  });

  it('requires the bearer scheme for user auth, with no duplicate header parameter', () => {
    const o = op(buildOpenApiDocument([createEvent], info), '/events', 'post');
    expect(o.security).toEqual([{ bearerAuth: [] }]);
    expect(headerNames(o)).toEqual(['#/components/parameters/RequestId']);
  });

  it('accepts either scheme for caller auth', () => {
    const o = op(buildOpenApiDocument([base({ auth: 'caller' })], info), '/x', 'get');
    expect(o.security).toEqual([{ bearerAuth: [] }, { serviceName: [] }]);
    expect(headerNames(o)).toEqual(['#/components/parameters/RequestId']);
  });

  it('requires the serviceName scheme and lists the allowed services', () => {
    const doc = buildOpenApiDocument(
      [base({ description: 'Does x.', auth: { services: ['tickets', 'reviews'] } })],
      info,
    );
    const o = op(doc, '/x', 'get');
    expect(o.security).toEqual([{ serviceName: [] }]);
    expect(o['x-allowed-services']).toEqual(['tickets', 'reviews']);
    expect(o.description).toMatch(/^Does x\./);
    expect(o.description).toContain('tickets, reviews');
    expect(o['x-internal']).toBe(true);
    expect(o.responses['401']).toBeDefined();
    expect(o.responses['403']).toBeDefined();
    expect(headerNames(o)).toEqual(['#/components/parameters/RequestId']);
  });

  it('requires the bearer scheme and documents the roles of a role route', () => {
    const doc = buildOpenApiDocument(
      [base({ description: 'Books it.', auth: { roles: ['promoter'] } })],
      info,
    );
    const o = op(doc, '/x', 'get');
    expect(o.security).toEqual([{ bearerAuth: [] }]);
    expect(o['x-required-roles']).toEqual(['promoter']);
    expect(o.description).toBe('Books it.\n\nRequires the role: promoter.');
    expect(o.responses['401']).toBeDefined();
    expect(o.responses['403'].description).toBe('The token lacks the required role: promoter.');
    expect(o['x-allowed-services']).toBeUndefined();
  });

  it('lists several roles', () => {
    const o = op(
      buildOpenApiDocument([base({ auth: { roles: ['admin', 'venue-manager'] } })], info),
      '/x',
      'get',
    );
    expect(o.description).toBe('Requires one of the roles: admin, venue-manager.');
  });

  it('marks public routes as needing no security', () => {
    const o = op(buildOpenApiDocument([getEvent], info), '/events/{eventId}', 'get');
    expect(o.security).toEqual([]);
    expect(o['x-allowed-services']).toBeUndefined();
  });

  it('shares X-Request-Id as an optional request parameter and a header of every response', () => {
    const doc = buildOpenApiDocument([getEvent, createEvent], info);
    expect(doc.components?.parameters?.['RequestId']).toMatchObject({
      in: 'header',
      name: 'X-Request-Id',
    });
    expect((doc.components?.parameters?.['RequestId'] as Loose).required).toBeFalsy();
    expect(doc.components?.headers?.['RequestId']).toMatchObject({ required: true });
    for (const o of [op(doc, '/events/{eventId}', 'get'), op(doc, '/events', 'post')]) {
      expect(o.parameters).toContainEqual({ $ref: '#/components/parameters/RequestId' });
      for (const response of Object.values<Loose>(o.responses)) {
        expect(response.headers['X-Request-Id']).toEqual({
          $ref: '#/components/headers/RequestId',
        });
      }
    }
  });

  it('declares a relative server behind the Gateway', () => {
    expect(buildOpenApiDocument([getEvent], info).servers).toEqual([
      { url: '/', description: 'Behind the Group 4 API Gateway' },
    ]);
  });

  it('adds automatic problem responses', () => {
    const o = op(buildOpenApiDocument([createEvent], info), '/events', 'post');
    expect(Object.keys(o.responses)).toEqual(expect.arrayContaining(['400', '401', '500']));
    expect(o.responses['403']).toBeUndefined();
    expect(o.responses['503']).toBeUndefined();
    const content = o.responses['400'].content['application/problem+json'];
    expect(content.schema.$ref).toBe('#/components/schemas/Problem');
  });

  it('adds 503 when the route calls other services, and no 400/401 when not applicable', () => {
    const doc = buildOpenApiDocument([base({ callsOtherServices: true })], info);
    const o = op(doc, '/x', 'get');
    expect(o.responses['503']).toBeDefined();
    expect(o.responses['400']).toBeUndefined();
    expect(o.responses['401']).toBeUndefined();
    expect(o.responses['500']).toBeDefined();
  });

  it('keeps a declared response over the automatic one', () => {
    const doc = buildOpenApiDocument(
      [
        base({
          auth: 'user',
          responses: { 200: { description: 'ok' }, 401: problemResponse('Custom 401') },
        }),
      ],
      info,
    );
    expect(op(doc, '/x', 'get').responses['401'].description).toBe('Custom 401');
  });

  it('documents queryInteger as a string with a pattern', () => {
    const doc = buildOpenApiDocument(
      [base({ request: { query: z.object({ page: queryInteger }) } })],
      info,
    );
    const page = op(doc, '/x', 'get').parameters.find((p: Loose) => p.name === 'page');
    expect(page.in).toBe('query');
    expect(page.schema.type).toBe('string');
    expect(page.schema.pattern).toBeDefined();
  });

  it('shares params schemas between routes and registers Problem once', () => {
    const other = defineRoute({
      operationId: 'deleteEvent',
      method: 'delete',
      path: '/events/:eventId',
      summary: 'd',
      tags: ['Events'],
      auth: 'user',
      request: { params: eventIdParams },
      responses: { 204: { description: 'gone' } },
    });
    const doc = buildOpenApiDocument([getEvent, other], info);
    expect(Object.keys(doc.components?.schemas ?? {}).filter((k) => k === 'Problem')).toHaveLength(
      1,
    );
    expect(Object.keys(doc.paths ?? {})).toEqual(['/events/{eventId}']);
  });

  it('throws on duplicate method and path', () => {
    expect(() => buildOpenApiDocument([base({}), base({ operationId: 'other' })], info)).toThrow(
      'Duplicate route GET /x',
    );
  });

  it('throws on paths that differ only in param names (one route to Express)', () => {
    const byId = base({
      path: '/e/:id',
      request: { params: z.object({ id: z.string() }) },
    });
    const byEventId = base({
      operationId: 'other',
      path: '/e/:eventId',
      request: { params: z.object({ eventId: z.string() }) },
    });
    expect(() => buildOpenApiDocument([byId, byEventId], info)).toThrow(
      'Duplicate route GET /e/:eventId (same as /e/:id)',
    );
    expect(() =>
      buildOpenApiDocument([byId, { ...byEventId, method: 'delete' }], info),
    ).not.toThrow();
  });

  it('throws on a duplicate operationId', () => {
    expect(() => buildOpenApiDocument([base({}), base({ path: '/y' })], info)).toThrow(
      'Duplicate operationId op',
    );
  });

  it('keeps definition order and is JSON-serialisable', () => {
    const doc = buildOpenApiDocument([createEvent, getEvent], info);
    expect(Object.keys(doc.paths ?? {})).toEqual(['/events', '/events/{eventId}']);
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });
});
