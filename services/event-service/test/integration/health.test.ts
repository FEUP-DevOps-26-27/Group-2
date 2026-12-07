import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/adapters/http/app.js';
import { HttpProblem } from '../../src/adapters/http/problem.js';
import { bind, defineRoute, jsonResponse } from '../../src/adapters/http/route.js';
import { createLogger } from '../../src/shared/logger.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

const testRoute = (method: 'get' | 'post', path: string, extra: object = {}) =>
  defineRoute({
    operationId: `${method}${path.replace(/\W+/g, '_')}`,
    method,
    path,
    summary: path,
    tags: ['test'],
    auth: 'public',
    responses: { 200: jsonResponse(z.unknown(), 'ok') },
    ...extra,
  });

const mount = (...defs: ReturnType<typeof testRoute>[]) => ({
  documentedRoutes: defs,
});

describe('platform http app', () => {
  it('GET /health/live returns 200', async () => {
    const res = await request(createApp({ logger })).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /health/ready returns 200 when checks pass', async () => {
    const app = createApp({ logger, readinessChecks: [{ name: 'db', check: async () => {} }] });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual([{ name: 'db', status: 'ok' }]);
  });

  it('GET /health/ready returns 503 listing failures', async () => {
    const app = createApp({
      logger,
      readinessChecks: [
        {
          name: 'db',
          check: async () => {
            throw new Error('down');
          },
        },
        { name: 'odd', check: () => Promise.reject('str') },
      ],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual([
      { name: 'db', status: 'failed', error: 'down' },
      { name: 'odd', status: 'failed', error: 'str' },
    ]);
  });

  it('echoes a provided X-Request-Id and generates one otherwise', async () => {
    const app = createApp({ logger });
    const echoed = await request(app).get('/health/live').set('X-Request-Id', 'abc-123');
    expect(echoed.headers['x-request-id']).toBe('abc-123');
    const generated = await request(app).get('/health/live');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns problem+json for unknown routes', async () => {
    const res = await request(createApp({ logger })).get('/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      instance: '/nope',
    });
  });

  it('returns 400 for invalid JSON', async () => {
    const echo = testRoute('post', '/echo', { request: { body: z.looseObject({}) } });
    const app = createApp({
      logger,
      routes: [bind(echo, (inp, res) => res.json(inp.body))],
      ...mount(echo),
    });
    const res = await request(app)
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('maps HttpProblem to its status, with and without type/detail', async () => {
    const full = testRoute('get', '/full');
    const bare = testRoute('get', '/bare');
    const app = createApp({
      logger,
      routes: [
        bind(full, () => {
          throw new HttpProblem({ status: 409, title: 'Conflict', detail: 'taken', type: 'urn:x' });
        }),
        bind(bare, () => {
          throw new HttpProblem({ status: 422, title: 'Unprocessable' });
        }),
      ],
      ...mount(full, bare),
    });
    const fullRes = await request(app).get('/full');
    expect(fullRes.status).toBe(409);
    expect(fullRes.body).toMatchObject({ type: 'urn:x', detail: 'taken' });
    const bareRes = await request(app).get('/bare');
    expect(bareRes.status).toBe(422);
    expect(bareRes.body.type).toBe('about:blank');
  });

  it('returns 500 hiding detail by default and exposing it when asked', async () => {
    const boom = testRoute('get', '/boom');
    const boomStr = testRoute('get', '/boom-str');
    const routes = [
      bind(boom, () => {
        throw new Error('secret');
      }),
      bind(boomStr, () => {
        throw 'plain';
      }),
    ];
    const documentedRoutes = [boom, boomStr];
    const hidden = await request(createApp({ logger, routes, documentedRoutes })).get('/boom');
    expect(hidden.status).toBe(500);
    expect(hidden.body.detail).toBeUndefined();
    const exposed = await request(
      createApp({ logger, routes, documentedRoutes, exposeErrors: true }),
    ).get('/boom');
    expect(exposed.body.detail).toBe('secret');
    const nonError = await request(
      createApp({ logger, routes, documentedRoutes, exposeErrors: true }),
    ).get('/boom-str');
    expect(nonError.status).toBe(500);
    expect(nonError.body.detail).toBeUndefined();
  });

  it('GET /openapi.json describes the platform routes', async () => {
    const res = await request(createApp({ logger })).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(Object.keys(res.body.paths)).toEqual(
      expect.arrayContaining(['/health/live', '/health/ready', '/metrics', '/openapi.json']),
    );
  });

  it('refuses to mount a route that is not in the documented routes', () => {
    const undocumented = testRoute('get', '/x');
    expect(() => createApp({ logger, routes: [bind(undocumented, () => {})] })).toThrow(
      /not in the documented routes/,
    );
  });

  it('mounts a documented route and lists it in /openapi.json', async () => {
    const ping = testRoute('get', '/ping');
    const app = createApp({
      logger,
      routes: [bind(ping, (_inp, res) => res.json({ pong: true }))],
      documentedRoutes: [ping],
    });
    expect((await request(app).get('/ping')).body).toEqual({ pong: true });
    const doc = await request(app).get('/openapi.json');
    expect(doc.body.paths['/ping'].get.operationId).toBe(ping.operationId);
  });

  it('warns about documented routes that are not bound, and only those', () => {
    const quiet = createLogger({ level: 'silent', nodeEnv: 'test' });
    const warn = vi.spyOn(quiet, 'warn');
    const bound = testRoute('get', '/bound');
    const unbound = testRoute('post', '/unbound');
    createApp({
      logger: quiet,
      routes: [bind(bound, (_inp, res) => res.json({}))],
      documentedRoutes: [bound, unbound],
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({ routes: ['POST /unbound'] });

    warn.mockClear();
    createApp({
      logger: quiet,
      routes: [bind(bound, (_inp, res) => res.json({}))],
      documentedRoutes: [bound],
    });
    expect(warn).not.toHaveBeenCalled();
  });
});
