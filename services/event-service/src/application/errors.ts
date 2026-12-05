/**
 * Application errors: failures that are not business rules (those are domain errors).
 * `adapters/http` maps `ConcurrencyConflictError` to 409.
 */
export class ConcurrencyConflictError extends Error {
  readonly code = 'concurrency-conflict';

  constructor(aggregate: string, id: string) {
    super(`${aggregate} ${id} was changed by another request; reload and retry`);
    this.name = 'ConcurrencyConflictError';
  }
}
