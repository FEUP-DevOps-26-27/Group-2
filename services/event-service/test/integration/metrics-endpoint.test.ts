import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/adapters/http/app.js';
import { ServiceMetrics } from '../../src/adapters/observability/metrics.js';
import { createLogger } from '../../src/shared/logger.js';
import { appWith, rawRoute } from '../support/raw-routes.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

describe('GET /metrics', () => {
  it('returns Prometheus text', async () => {
    const res = await request(createApp({ logger, metrics: new ServiceMetrics() })).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain('process_cpu_user_seconds_total');
  });

  it('labels requests by route template', async () => {
    const app = createApp({ logger, metrics: new ServiceMetrics() });
    await request(app).get('/health/live');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('route="/health/live"');
  });

  it('gives unknown paths the shared unmatched label', async () => {
    const app = createApp({ logger, metrics: new ServiceMetrics() });
    await request(app).get('/nope/1');
    await request(app).get('/nope/2');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('route="unmatched",status_code="404"} 2');
    expect(res.text).not.toContain('/nope');
  });

  const eventRoutes = [
    rawRoute('get', '/events/:eventId', (req, res) => {
      if (req.params['eventId'] === 'boom') throw new Error('boom');
      res.json({});
    }),
    rawRoute('get', '/events/:eventId/fall-through', (_q, _r, next) => {
      next();
    }),
  ];
  const eventsApp = () => appWith({ logger, metrics: new ServiceMetrics() }, ...eventRoutes);

  it('keeps the full template of a parameterised route', async () => {
    const app = eventsApp();
    await request(app).get('/events/abc');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('route="/events/:eventId",status_code="200"');
  });

  it('keeps the full template when the handler throws', async () => {
    const app = eventsApp();
    await request(app).get('/events/boom');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('route="/events/:eventId",status_code="500"');
  });

  it('labels an unknown method or path, or a fall-through from a handler, as unmatched', async () => {
    const app = eventsApp();
    await request(app).post('/events/abc');
    await request(app).get('/events/abc/fall-through');
    await request(app).get('/events/abc/def/ghi');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain(
      'http_requests_total{method="POST",route="unmatched",status_code="404"} 1',
    );
    expect(res.text).toContain(
      'http_requests_total{method="GET",route="unmatched",status_code="404"} 2',
    );
    expect(res.text).not.toContain('route="/:eventId"');
    expect(res.text).not.toContain('fall-through');
  });

  it('serves the other metrics when the outbox backlog count fails', async () => {
    const metrics = new ServiceMetrics();
    metrics.trackOutboxBacklog(() => Promise.reject(new Error('db down')));
    const res = await request(createApp({ logger, metrics })).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('process_cpu_user_seconds_total');
  });

  it('has no /metrics route without the metrics option', async () => {
    const res = await request(createApp({ logger })).get('/metrics');
    expect(res.status).toBe(404);
  });
});
