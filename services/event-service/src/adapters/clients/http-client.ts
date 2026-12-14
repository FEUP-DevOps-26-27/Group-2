import CircuitBreaker from 'opossum';
import { DependencyUnavailableError, type Dependency } from '../../application/errors.js';
import type { Logger } from '../../shared/logger.js';
import type { ServiceMetrics } from '../observability/metrics.js';
import { REQUEST_ID_HEADER } from '../http/request-id.js';
import { RequestContext } from '../http/request-context.js';

export interface BreakerSettings {
  errorThresholdPercentage: number;
  volumeThreshold: number;
  resetTimeoutMs: number;
  rollingCountTimeoutMs: number;
}

export const DEFAULT_BREAKER: BreakerSettings = {
  errorThresholdPercentage: 50,
  volumeThreshold: 5,
  resetTimeoutMs: 10_000,
  rollingCountTimeoutMs: 10_000,
};

export interface HttpClientOptions {
  dependency: Dependency;
  baseUrl: string;
  timeoutMs: number;
  breaker?: BreakerSettings;
  logger: Logger;
  metrics?: ServiceMetrics;
  /**
   * Forward the current request's verified `Authorization` header. For dependencies reached through
   * Group 4's Gateway, which authorize the user and not the calling service (Tickets, Group 3).
   */
  forwardAuthorization?: boolean;
}

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
}

/** `body` is the parsed JSON, or null when the response is empty or not JSON. */
export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface HttpTransport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

export type BreakerState = 'closed' | 'open' | 'half-open';

/**
 * fetch with a per-call timeout behind a circuit breaker. Network errors, timeouts, 5xx and an
 * open circuit all surface as DependencyUnavailableError; 4xx responses are returned to the caller
 * and never count as failures.
 */
export class ResilientHttpClient implements HttpTransport {
  static readonly SERVICE_NAME = 'events';

  private readonly dependency: Dependency;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly forwardAuthorization: boolean;
  private readonly breaker: CircuitBreaker<[HttpRequest], HttpResponse>;

  constructor(options: HttpClientOptions) {
    this.dependency = options.dependency;
    this.baseUrl = options.baseUrl;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger;
    this.forwardAuthorization = options.forwardAuthorization ?? false;
    const settings = options.breaker ?? DEFAULT_BREAKER;
    this.breaker = new CircuitBreaker((req: HttpRequest) => this.send(req), {
      timeout: false,
      errorThresholdPercentage: settings.errorThresholdPercentage,
      volumeThreshold: settings.volumeThreshold,
      resetTimeout: settings.resetTimeoutMs,
      rollingCountTimeout: settings.rollingCountTimeoutMs,
    });
    const log = { dependency: this.dependency };
    const metrics = options.metrics;
    metrics?.setBreakerState(this.dependency, 'closed');
    metrics?.initDependencyCalls(this.dependency);
    this.breaker.on('open', () => {
      metrics?.setBreakerState(this.dependency, 'open');
      this.logger.warn(log, 'circuit breaker opened');
    });
    this.breaker.on('halfOpen', () => {
      metrics?.setBreakerState(this.dependency, 'half-open');
      this.logger.warn(log, 'circuit breaker half-open');
    });
    this.breaker.on('close', () => {
      metrics?.setBreakerState(this.dependency, 'closed');
      this.logger.info(log, 'circuit breaker closed');
    });
    this.breaker.on('success', () => metrics?.recordDependencyCall(this.dependency, 'success'));
    this.breaker.on('failure', () => metrics?.recordDependencyCall(this.dependency, 'failure'));
    this.breaker.on('reject', () => metrics?.recordDependencyCall(this.dependency, 'rejected'));
  }

  get state(): BreakerState {
    if (this.breaker.opened) return 'open';
    if (this.breaker.halfOpen) return 'half-open';
    return 'closed';
  }

  async request(req: HttpRequest): Promise<HttpResponse> {
    try {
      return await this.breaker.fire(req);
    } catch (err) {
      const fields = { dependency: this.dependency, method: req.method, path: req.path, err };
      // An open circuit rejects instantly; the breaker's `open` event already logged it once at warn.
      if ((err as { code?: unknown }).code === 'EOPENBREAKER') {
        this.logger.debug(fields, 'dependency call rejected: circuit open');
      } else {
        this.logger.warn(fields, 'dependency call failed');
      }
      throw new DependencyUnavailableError(this.dependency, err);
    }
  }

  /** The breaker action: throws on network error, timeout and 5xx; returns for anything below 500. */
  private async send(req: HttpRequest): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      ...req.headers,
      'X-Service-Name': ResilientHttpClient.SERVICE_NAME,
    };
    const ctx = RequestContext.current();
    if (ctx?.requestId) headers[REQUEST_ID_HEADER] = ctx.requestId;
    if (this.forwardAuthorization && ctx?.authorization)
      headers['Authorization'] = ctx.authorization;
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(this.buildUrl(req), {
      method: req.method,
      headers,
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.status >= 500) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${this.dependency} answered ${response.status}`);
    }
    const text = await response.text();
    return { status: response.status, body: ResilientHttpClient.parse(text) };
  }

  private buildUrl(req: HttpRequest): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) params.set(key, String(value));
    }
    const qs = params.toString();
    return `${this.baseUrl}${req.path}${qs ? `?${qs}` : ''}`;
  }

  private static parse(text: string): unknown {
    if (text.length === 0) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
}
