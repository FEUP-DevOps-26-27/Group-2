import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextData {
  requestId: string;
}

/** Per-request data available anywhere down the call stack (used to propagate X-Request-Id). */
export class RequestContext {
  private static readonly storage = new AsyncLocalStorage<RequestContextData>();

  static run<T>(ctx: RequestContextData, fn: () => T): T {
    return RequestContext.storage.run(ctx, fn);
  }

  static current(): RequestContextData | undefined {
    return RequestContext.storage.getStore();
  }
}
