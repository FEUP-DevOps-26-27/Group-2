import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/adapters/http/app.js';
import { ServiceMetrics } from '../../src/adapters/observability/metrics.js';
import { createLogger } from '../../src/shared/logger.js';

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

  it('keeps the template for routes mounted with a base path', async () => {
    const app = createApp({
      logger,
      metrics: new ServiceMetrics(),
      registerRoutes: (a) => {
        a.get('/events/:eventId', (_q, r) => {
          r.json({});
        });
      },
    });
    await request(app).get('/events/abc');
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('route="/events/:eventId"');
  });

  it('has no /metrics route without the metrics option', async () => {
    const res = await request(createApp({ logger })).get('/metrics');
    expect(res.status).toBe(404);
  });
});
