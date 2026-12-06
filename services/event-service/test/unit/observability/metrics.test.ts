import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('publishes zero series for the counters whose first event matters', async () => {
    const m = new ServiceMetrics({ collectDefaults: false });
    m.initDependencyCalls('places');
    m.initFallback('places', 'stored-place-copy');
    m.initOutboxPublishes();
    m.initConsumed('q', ['handled', 'failed']);
    const { body } = await m.render();
    for (const outcome of ['success', 'failure', 'rejected']) {
      expect(body).toContain(`dependency_calls_total{dependency="places",outcome="${outcome}"} 0`);
    }
    expect(body).toContain('fallbacks_total{dependency="places",fallback="stored-place-copy"} 0');
    expect(body).toContain('outbox_publish_total{outcome="published"} 0');
    expect(body).toContain('outbox_publish_total{outcome="failed"} 0');
    expect(body).toContain('messages_consumed_total{queue="q",outcome="handled"} 0');
    expect(body).toContain('messages_consumed_total{queue="q",outcome="failed"} 0');
  });

  describe('outbox backlog gauge', () => {
    afterEach(() => vi.useRealTimers());

    it('exposes the count at each scrape', async () => {
      const m = new ServiceMetrics({ collectDefaults: false });
      m.trackOutboxBacklog(() => Promise.resolve(4));
      expect((await m.render()).body).toContain('outbox_pending_messages 4');
    });

    it('a count that rejects keeps the last value and does not fail the render', async () => {
      const m = new ServiceMetrics({ collectDefaults: false });
      let fail = false;
      m.trackOutboxBacklog(() =>
        fail ? Promise.reject(new Error('db down')) : Promise.resolve(4),
      );
      await m.render();
      fail = true;
      const { body } = await m.render();
      expect(body).toContain('outbox_pending_messages 4');
    });

    it('a count that hangs is abandoned after the timeout', async () => {
      vi.useFakeTimers();
      const m = new ServiceMetrics({ collectDefaults: false });
      m.trackOutboxBacklog(() => new Promise<number>(() => undefined));
      m.observeHttpRequest('GET', '/x', 200, 0.01);
      const rendering = m.render();
      await vi.advanceTimersByTimeAsync(ServiceMetrics.BACKLOG_TIMEOUT_MS);
      expect((await rendering).body).toContain('http_requests_total');
    });
  });
});
