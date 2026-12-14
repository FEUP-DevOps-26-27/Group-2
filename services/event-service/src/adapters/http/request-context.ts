import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextData {
  requestId: string;
  /** The caller's `Authorization` header, set once its bearer token is verified. */
  authorization?: string;
}

/**
 * Per-request data available anywhere down the call stack: X-Request-Id, and the verified
 * Authorization header for the clients that forward it (Tickets, through Group 4's Gateway).
 */
export class RequestContext {
  private static readonly storage = new AsyncLocalStorage<RequestContextData>();

  static run<T>(ctx: RequestContextData, fn: () => T): T {
    return RequestContext.storage.run(ctx, fn);
  }

  static current(): RequestContextData | undefined {
    return RequestContext.storage.getStore();
  }

  /** Records the verified Authorization header for the rest of the request. */
  static setAuthorization(authorization: string): void {
    const ctx = RequestContext.storage.getStore();
    if (ctx) ctx.authorization = authorization;
  }
}
