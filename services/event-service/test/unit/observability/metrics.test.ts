import { describe, expect, it } from 'vitest';
import { ServiceMetrics } from '../../../src/adapters/observability/metrics.js';

describe('ServiceMetrics', () => {
  it('observeHttpRequest counts and times by route template', async () => {
    const m = new ServiceMetrics({ collectDefaults: false });
    m.observeHttpRequest('GET', '/health/live', 200, 0.01);
    m.observeHttpRequest('GET', '/health/live', 200, 0.01);
    const { body } = await m.render();
    expect(body).toContain(
      'http_requests_total{method="GET",route="/health/live",status_code="200"} 2',
    );
    expect(body).toContain(
      'http_request_duration_seconds_count{method="GET",route="/health/live",status_code="200"} 2',
    );
  });

  it('two instances do not share a registry', async () => {
    const a = new ServiceMetrics();
    const b = new ServiceMetrics();
    a.observeHttpRequest('GET', '/x', 200, 0.01);
    expect((await a.render()).body).toContain('route="/x"');
    expect((await b.render()).body).not.toContain('route="/x"');
  });
});
