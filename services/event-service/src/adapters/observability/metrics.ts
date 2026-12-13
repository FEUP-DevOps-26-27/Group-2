import type { Dependency } from '../../application/errors.js';
import type { FallbackRecorder } from '../../application/ports.js';
import type { BreakerState } from '../clients/http-client.js';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export type CallOutcome = 'success' | 'failure' | 'rejected';

export interface ServiceMetricsOptions {
  collectDefaults?: boolean;
}

/** The service's Prometheus metrics. Each instance owns its registry (never the global one). */
export class ServiceMetrics implements FallbackRecorder {
  static readonly BREAKER_STATE_VALUES: Record<BreakerState, number> = {
    closed: 0,
    'half-open': 1,
    open: 2,
  };
  static readonly CALL_OUTCOMES: readonly CallOutcome[] = ['success', 'failure', 'rejected'];
  static readonly OUTBOX_OUTCOMES = ['published', 'failed'] as const;
  /** A backlog count slower than this is skipped for that scrape. */
  static readonly BACKLOG_TIMEOUT_MS = 1000;
  static readonly HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

  readonly registry = new Registry();
  private readonly httpRequests: Counter<'method' | 'route' | 'status_code'>;
  private readonly httpErrors: Counter<'method' | 'route' | 'status_code'>;
  private readonly httpDuration: Histogram<'method' | 'route' | 'status_code'>;
  private readonly breakerState: Gauge<'dependency'>;
  private readonly breakerOpened: Counter<'dependency'>;
  private readonly dependencyCalls: Counter<'dependency' | 'outcome'>;
  private readonly fallbacks: Counter<'dependency' | 'fallback'>;
  private readonly outboxPublishes: Counter<'outcome'>;
  private readonly consumed: Counter<'queue' | 'outcome'>;

  constructor(options: ServiceMetricsOptions = {}) {
    const { collectDefaults = true } = options;
    if (collectDefaults) collectDefaultMetrics({ register: this.registry });
    this.httpRequests = new Counter({
      name: 'http_requests_total',
      help: 'HTTP requests by method, route template and status code',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });
    this.httpErrors = new Counter({
      name: 'http_errors_total',
      help: 'HTTP error responses (4xx/5xx) by method, route template and status code',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });
    this.httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration by method, route template and status code',
      labelNames: ['method', 'route', 'status_code'],
      buckets: ServiceMetrics.HTTP_BUCKETS,
      registers: [this.registry],
    });
    this.breakerState = new Gauge({
      name: 'circuit_breaker_state',
      help: 'Circuit breaker state by dependency: closed 0, half-open 1, open 2',
      labelNames: ['dependency'],
      registers: [this.registry],
    });
    // The gauge is sampled every scrape; this counter keeps every opening, however short.
    this.breakerOpened = new Counter({
      name: 'circuit_breaker_opened_total',
      help: 'Times a circuit breaker moved to open, by dependency',
      labelNames: ['dependency'],
      registers: [this.registry],
    });
    this.dependencyCalls = new Counter({
      name: 'dependency_calls_total',
      help: 'Calls to a dependency by outcome (success, failure, rejected by an open circuit)',
      labelNames: ['dependency', 'outcome'],
      registers: [this.registry],
    });
    this.fallbacks = new Counter({
      name: 'fallbacks_total',
      help: 'Dependency failures answered with a fallback instead of an error',
      labelNames: ['dependency', 'fallback'],
      registers: [this.registry],
    });
    this.outboxPublishes = new Counter({
      name: 'outbox_publish_total',
      help: 'Outbox publish attempts by outcome (published, failed)',
      labelNames: ['outcome'],
      registers: [this.registry],
    });
    this.consumed = new Counter({
      name: 'messages_consumed_total',
      help: 'Consumed messages by queue and outcome',
      labelNames: ['queue', 'outcome'],
      registers: [this.registry],
    });
  }

  observeHttpRequest(method: string, route: string, status: number, seconds: number): void {
    const labels = { method, route, status_code: String(status) };
    this.httpRequests.inc(labels);
    if (status >= 400) {
      this.httpErrors.inc(labels);
    }
    this.httpDuration.observe(labels, seconds);
  }

  setBreakerState(dependency: Dependency, state: BreakerState): void {
    this.breakerState.set({ dependency }, ServiceMetrics.BREAKER_STATE_VALUES[state]);
    // inc(0) publishes the zero series, so increase() sees the first opening.
    this.breakerOpened.inc({ dependency }, state === 'open' ? 1 : 0);
  }

  /** Publishes the zero series of a dependency's calls, so `increase()` sees the first call. */
  initDependencyCalls(dependency: Dependency): void {
    for (const outcome of ServiceMetrics.CALL_OUTCOMES) {
      this.dependencyCalls.inc({ dependency, outcome }, 0);
    }
  }

  /** Publishes the zero series of a fallback. */
  initFallback(dependency: Dependency, fallback: string): void {
    this.fallbacks.inc({ dependency, fallback }, 0);
  }

  /** Publishes the zero series of the outbox publish outcomes. */
  initOutboxPublishes(): void {
    for (const outcome of ServiceMetrics.OUTBOX_OUTCOMES) this.outboxPublishes.inc({ outcome }, 0);
  }

  /** Publishes the zero series of a queue's consume outcomes. */
  initConsumed(queue: string, outcomes: readonly string[]): void {
    for (const outcome of outcomes) this.consumed.inc({ queue, outcome }, 0);
  }

  recordDependencyCall(dependency: Dependency, outcome: CallOutcome): void {
    this.dependencyCalls.inc({ dependency, outcome });
  }

  recordFallback(dependency: Dependency, fallback: string): void {
    this.fallbacks.inc({ dependency, fallback });
  }

  recordOutboxPublish(outcome: (typeof ServiceMetrics.OUTBOX_OUTCOMES)[number]): void {
    this.outboxPublishes.inc({ outcome });
  }

  /**
   * Exposes the number of unpublished outbox rows, read at each scrape. If the count rejects or takes
   * longer than BACKLOG_TIMEOUT_MS the gauge keeps its last value: a slow database never fails `/metrics`.
   */
  trackOutboxBacklog(count: () => Promise<number>): void {
    new Gauge({
      name: 'outbox_pending_messages',
      help: 'Outbox rows not yet published',
      registers: [this.registry],
      async collect() {
        let timer: NodeJS.Timeout | undefined;
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('outbox backlog count timed out'));
            }, ServiceMetrics.BACKLOG_TIMEOUT_MS);
          });
          this.set(await Promise.race([count(), timeout]));
        } catch {
          // keep the last value
        } finally {
          clearTimeout(timer);
        }
      },
    });
  }

  recordConsumed(queue: string, outcome: string): void {
    this.consumed.inc({ queue, outcome });
  }

  async render(): Promise<{ contentType: string; body: string }> {
    return { contentType: this.registry.contentType, body: await this.registry.metrics() };
  }
}
