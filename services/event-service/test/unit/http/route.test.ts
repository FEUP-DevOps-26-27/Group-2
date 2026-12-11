import express from 'express';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { identify } from '../../../src/adapters/http/auth.js';
import { asUser, testVerifier } from '../../support/auth.js';
import { errorHandler } from '../../../src/adapters/http/problem.js';
import {
  bind,
  defineRoute,
  jsonResponse,
  toOpenApiPath,
  type BoundRoute,
} from '../../../src/adapters/http/route.js';
import { queryInteger } from '../../../src/adapters/http/validate.js';

const logger = pino({ level: 'silent' });

function appWith(bound: BoundRoute) {
  const app = express();
  app.use(express.json(), identify({ verifier: testVerifier, listener: 'internal', logger }));
  app[bound.definition.method](bound.definition.path, ...bound.handler);
  app.use(errorHandler(logger));
  return app;
}

const base = {
  operationId: 'thing',
  method: 'post',
  path: '/things/:eventId',
  summary: 's',
  tags: ['t'],
  responses: { 200: jsonResponse(z.record(z.string(), z.unknown()), 'ok') },
} as const;

describe('toOpenApiPath', () => {
  it('converts Express params to OpenAPI params', () => {
    expect(toOpenApiPath('/events/:eventId')).toBe('/events/{eventId}');
    expect(toOpenApiPath('/events/:eventId/places/:placeId')).toBe(
      '/events/{eventId}/places/{placeId}',
    );
    expect(toOpenApiPath('/health/live')).toBe('/health/live');
  });
});

describe('defineRoute', () => {
  it('throws when a path param has no params schema', () => {
    expect(() => defineRoute({ ...base, auth: 'public', path: '/events/:eventId' })).toThrow();
  });

  it('throws when a path param is missing from the params schema', () => {
    expect(() =>
      defineRoute({
        ...base,
        auth: 'public',
        path: '/events/:eventId',
        request: { params: z.object({ other: z.string() }) },
      }),
    ).toThrow(/eventId/);
  });

  it('throws when the params schema has a key that is not a path param', () => {
    expect(() =>
      defineRoute({
        ...base,
        auth: 'public',
        path: '/events/:eventId',
        request: { params: z.object({ eventId: z.string(), extra: z.string() }) },
      }),
    ).toThrow(/extra/);
    expect(() =>
      defineRoute({
        ...base,
        auth: 'public',
        path: '/events',
        request: { params: z.object({ eventId: z.string() }) },
      }),
    ).toThrow(/eventId/);
  });

  it('accepts params keys equal to the path params, in any order', () => {
    expect(() =>
      defineRoute({
        ...base,
        auth: 'public',
        path: '/events/:eventId/places/:placeId',
        request: { params: z.object({ placeId: z.string(), eventId: z.string() }) },
      }),
    ).not.toThrow();
  });

  it('throws on an empty operationId', () => {
    expect(() => defineRoute({ ...base, auth: 'public', path: '/x', operationId: '' })).toThrow();
  });
});

describe('bind', () => {
  const route = (auth: Parameters<typeof defineRoute>[0]['auth']) =>
    bind(
      defineRoute({
        ...base,
        auth,
        request: {
          params: z.object({ eventId: z.string() }),
          query: z.object({ page: queryInteger }),
          body: z.object({ reason: z.string().min(1) }),
        },
      }),
      ({ params, query, body }, res) => {
        res.json({ eventId: params.eventId, page: query.page, reason: body.reason });
      },
    );

  it('rejects a user route without a token', async () => {
    const res = await request(appWith(route('user')))
      .post('/things/e1?page=2')
      .send({});
    expect(res.status).toBe(401);
  });

  it('forbids a token without the required role', async () => {
    const res = await request(appWith(route({ roles: ['promoter'] })))
      .post('/things/e1?page=2')
      .set(await asUser('u1', ['client']))
      .send({ reason: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.type).toBe('urn:group2:problem:forbidden-role');
  });

  it('lets a token with the required role through', async () => {
    const res = await request(appWith(route({ roles: ['promoter'] })))
      .post('/things/e1?page=2')
      .set(await asUser('u1', ['client', 'promoter']))
      .send({ reason: 'x' });
    expect(res.status).toBe(200);
  });

  it('forbids a service not in the list', async () => {
    const res = await request(appWith(route({ services: ['tickets'] })))
      .post('/things/e1?page=2')
      .set('X-Service-Name', 'reviews')
      .send({ reason: 'x' });
    expect(res.status).toBe(403);
  });

  it('rejects an invalid body with the failing path', async () => {
    const res = await request(appWith(route('caller')))
      .post('/things/e1?page=2')
      .set(await asUser('u1'))
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.errors[0].path).toBe('body.reason');
  });

  it('passes parsed input to the handler', async () => {
    const res = await request(appWith(route('user')))
      .post('/things/e1?page=2')
      .set(await asUser('u1'))
      .send({ reason: 'why' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eventId: 'e1', page: 2, reason: 'why' });
  });

  it('lets a public route through without headers', async () => {
    const bound = bind(defineRoute({ ...base, auth: 'public', path: '/open' }), (_in, res) => {
      res.json({ ok: true });
    });
    const res = await request(appWith(bound)).post('/open');
    expect(res.status).toBe(200);
  });
});
