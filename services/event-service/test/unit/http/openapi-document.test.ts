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
const headers = (o: Loose): Loose[] => (o.parameters ?? []).filter((p: Loose) => p.in === 'header');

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

  it('adds X-User-Id for user auth', () => {
    const o = op(buildOpenApiDocument([createEvent], info), '/events', 'post');
    expect(o.parameters).toContainEqual(
      expect.objectContaining({ in: 'header', name: 'X-User-Id', required: true }),
    );
  });

  it('makes both headers optional for caller auth', () => {
    const doc = buildOpenApiDocument([base({ auth: 'caller' })], info);
    const hs = headers(op(doc, '/x', 'get'));
    const user = hs.find((h) => h.name === 'X-User-Id');
    const svc = hs.find((h) => h.name === 'X-Service-Name');
    expect(user.required).toBeFalsy();
    expect(svc.required).toBeFalsy();
    expect(user.description).toMatch(/one of/i);
  });

  it('requires X-Service-Name and lists the services', () => {
    const doc = buildOpenApiDocument([base({ auth: { services: ['tickets', 'reviews'] } })], info);
    const svc = headers(op(doc, '/x', 'get')).find((h) => h.name === 'X-Service-Name');
    expect(svc.required).toBe(true);
    expect(svc.description).toContain('tickets');
    expect(svc.description).toContain('reviews');
    expect(op(doc, '/x', 'get').responses['403']).toBeDefined();
  });

  it('adds only X-Request-Id for public routes', () => {
    const names = headers(
      op(buildOpenApiDocument([getEvent], info), '/events/{eventId}', 'get'),
    ).map((h) => h.name);
    expect(names).toEqual(['X-Request-Id']);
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

  it('keeps definition order and is JSON-serialisable', () => {
    const doc = buildOpenApiDocument([createEvent, getEvent], info);
    expect(Object.keys(doc.paths ?? {})).toEqual(['/events', '/events/{eventId}']);
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });
});
