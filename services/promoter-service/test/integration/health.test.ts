import { pino } from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/adapters/http/app.js';
import { HttpProblem } from '../../src/adapters/http/problem.js';

const logger = pino({ level: 'silent' });

function makeApp(readinessChecks: { name: string; check: () => Promise<void> }[] = []) {
  return createApp({
    logger,
    readinessChecks,
    registerRoutes: (app) => {
      app.get('/boom-problem', () => {
        throw new HttpProblem({ status: 409, title: 'Conflict', detail: 'nope', type: 'urn:x' });
      });
      app.get('/boom-problem-min', () => {
        throw new HttpProblem({ status: 403, title: 'Forbidden' });
      });
      app.get('/boom', () => {
        throw new Error('kaboom');
      });
      app.get('/boom-string', () => {
        throw 'plain string';
      });
      app.post('/echo', (req, res) => {
        res.json(req.body);
      });
    },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('health', () => {
  it('live returns 200', async () => {
    const res = await request(makeApp()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('ready returns 200 with no checks', async () => {
    const res = await request(makeApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: {} });
  });

  it('ready returns 200 when checks pass', async () => {
    const res = await request(makeApp([{ name: 'db', check: async () => {} }])).get(
      '/health/ready',
    );
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ db: 'ok' });
  });

  it('ready returns 503 naming failing checks', async () => {
    const res = await request(
      makeApp([
        { name: 'db', check: () => Promise.reject(new Error('down')) },
        { name: 'ok', check: async () => {} },
      ]),
    ).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.failing).toEqual(['db']);
    expect(res.body.checks).toEqual({ db: 'failed', ok: 'ok' });
  });
});

describe('request id', () => {
  it('echoes a provided id', async () => {
    const res = await request(makeApp()).get('/health/live').set('X-Request-Id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  it('generates one when absent', async () => {
    const res = await request(makeApp()).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('errors (problem+json)', () => {
  it('unknown route is 404', async () => {
    const res = await request(makeApp()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ type: 'about:blank', status: 404, instance: '/nope' });
    expect(res.body.requestId).toBeTruthy();
  });

  it('invalid JSON body is 400', async () => {
    const res = await request(makeApp())
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.detail).toBe('Malformed JSON body');
  });

  it('HttpProblem keeps its status, title, detail and type', async () => {
    const res = await request(makeApp()).get('/boom-problem');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ title: 'Conflict', detail: 'nope', type: 'urn:x' });
  });

  it('HttpProblem without optional fields', async () => {
    const res = await request(makeApp()).get('/boom-problem-min');
    expect(res.status).toBe(403);
    expect(res.body.type).toBe('about:blank');
  });

  it('generic error is 500 with detail outside production', async () => {
    const res = await request(makeApp()).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.detail).toBe('kaboom');
  });

  it('non-Error throw is 500', async () => {
    const res = await request(makeApp()).get('/boom-string');
    expect(res.status).toBe(500);
    expect(res.body.detail).toBe('plain string');
  });

  it('hides detail in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await request(makeApp()).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.detail).toBeUndefined();
  });
});
