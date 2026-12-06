import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from '../../src/adapters/clients/http-client.js';

/** Records each request and answers with the queued responses (or errors), in order. */
export class FakeTransport implements HttpTransport {
  readonly requests: HttpRequest[] = [];
  private readonly queue: Array<HttpResponse | Error> = [];

  respond(...responses: Array<HttpResponse | Error>): this {
    this.queue.push(...responses);
    return this;
  }

  request(req: HttpRequest): Promise<HttpResponse> {
    this.requests.push(req);
    const next = this.queue.shift();
    if (next === undefined) {
      return Promise.reject(
        new Error(`FakeTransport: no response queued for ${req.method} ${req.path}`),
      );
    }
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }
}
