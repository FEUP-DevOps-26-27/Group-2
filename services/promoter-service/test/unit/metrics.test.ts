import { describe, expect, it } from 'vitest';
import { ServiceMetrics } from '../../src/adapters/observability/metrics.js';

describe('ServiceMetrics', () => {
  it('records http_requests_total and http_request_duration_seconds for 2xx responses without incrementing http_errors_total', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });

    metrics.observeHttpRequest('GET', '/promoters/:id', 200, 0.042);

    const { contentType, body } = await metrics.render();
    expect(contentType).toContain('text/plain');
    expect(body).toContain(
      'http_requests_total{method="GET",route="/promoters/:id",status_code="200"} 1',
    );
    expect(body).toContain(
      'http_request_duration_seconds_count{method="GET",route="/promoters/:id",status_code="200"} 1',
    );
    expect(body).not.toContain('http_errors_total{');
  });

  it('increments http_errors_total for 4xx and 5xx responses', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });

    metrics.observeHttpRequest('POST', '/promoters', 400, 0.01);
    metrics.observeHttpRequest('GET', '/promoters/:id', 503, 0.25);

    const { body } = await metrics.render();
    expect(body).toContain(
      'http_errors_total{method="POST",route="/promoters",status_code="400"} 1',
    );
    expect(body).toContain(
      'http_errors_total{method="GET",route="/promoters/:id",status_code="503"} 1',
    );
  });

  it('collects default process metrics when collectDefaults is true', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: true });

    const { body } = await metrics.render();
    expect(body).toContain('process_cpu_');
  });
});
