import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/adapters/http/app.js';
import { RequestContext } from '../../../src/adapters/http/request-context.js';

const app = createApp({
  logger: pino({ level: 'silent' }),
  registerRoutes: (a) => {
    a.get('/ctx', async (_req, res) => {
      await Promise.resolve();
      res.json({ requestId: RequestContext.current()?.requestId });
    });
  },
});

describe('request id', () => {
  it('reuses the incoming X-Request-Id and exposes it through RequestContext', async () => {
    const res = await request(app).get('/ctx').set('X-Request-Id', 'abc');
    expect(res.headers['x-request-id']).toBe('abc');
    expect(res.body).toEqual({ requestId: 'abc' });
  });

  it('generates an id when none is sent', async () => {
    const res = await request(app).get('/ctx');
    const id = res.headers['x-request-id'] as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body).toEqual({ requestId: id });
  });

  it('has no current context outside a request', () => {
    expect(RequestContext.current()).toBeUndefined();
  });
});
