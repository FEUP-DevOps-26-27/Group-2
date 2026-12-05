/**
 * Application errors: failures that are not business rules (those are domain errors).
 * `adapters/http` maps `ConcurrencyConflictError` to 409, `DependencyUnavailableError` to 503 and
 * `PlacesRefusedError` to 409 or 422.
 */
export class ConcurrencyConflictError extends Error {
  readonly code = 'concurrency-conflict';

  constructor(aggregate: string, id: string) {
    super(`${aggregate} ${id} was changed by another request; reload and retry`);
    this.name = 'ConcurrencyConflictError';
  }
}

/** The other services the Event service calls. */
export type Dependency = 'promoter-service' | 'places' | 'tickets' | 'reviews';

/** A dependency could not be reached or answered nonsense (timeout, network, 5xx, bad body, open breaker). */
export class DependencyUnavailableError extends Error {
  readonly code = 'dependency-unavailable';
  readonly dependency: Dependency;

  constructor(dependency: Dependency, cause?: unknown) {
    super(`${dependency} is unavailable; retry later`, { cause });
    this.name = 'DependencyUnavailableError';
    this.dependency = dependency;
  }
}

/** Places (Group 5) refused a request for a business reason: 409 (`conflict`) or 422 (`unprocessable`). */
export class PlacesRefusedError extends Error {
  readonly kind: 'conflict' | 'unprocessable';
  readonly code: string;

  constructor(kind: 'conflict' | 'unprocessable', code: string, detail: string) {
    super(detail);
    this.name = 'PlacesRefusedError';
    this.kind = kind;
    this.code = code;
  }
}
