import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/adapters/http/app.js';
import { HttpProblem } from '../../src/adapters/http/problem.js';
import { createLogger } from '../../src/shared/logger.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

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
    const app = createApp({
      logger,
      registerRoutes: (a) => {
        a.post('/echo', (req, res) => {
          res.json(req.body);
        });
      },
    });
    const res = await request(app)
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('maps HttpProblem to its status, with and without type/detail', async () => {
    const app = createApp({
      logger,
      registerRoutes: (a) => {
        a.get('/full', () => {
          throw new HttpProblem({ status: 409, title: 'Conflict', detail: 'taken', type: 'urn:x' });
        });
        a.get('/bare', () => {
          throw new HttpProblem({ status: 422, title: 'Unprocessable' });
        });
      },
    });
    const full = await request(app).get('/full');
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ type: 'urn:x', detail: 'taken' });
    const bare = await request(app).get('/bare');
    expect(bare.status).toBe(422);
    expect(bare.body.type).toBe('about:blank');
  });

  it('returns 500 hiding detail by default and exposing it when asked', async () => {
    const routes = (a: Express): void => {
      a.get('/boom', () => {
        throw new Error('secret');
      });
      a.get('/boom-str', () => {
        throw 'plain';
      });
    };
    const hidden = await request(createApp({ logger, registerRoutes: routes })).get('/boom');
    expect(hidden.status).toBe(500);
    expect(hidden.body.detail).toBeUndefined();
    const exposed = await request(
      createApp({ logger, registerRoutes: routes, exposeErrors: true }),
    ).get('/boom');
    expect(exposed.body.detail).toBe('secret');
    const nonError = await request(
      createApp({ logger, registerRoutes: routes, exposeErrors: true }),
    ).get('/boom-str');
    expect(nonError.status).toBe(500);
    expect(nonError.body.detail).toBeUndefined();
  });
});
