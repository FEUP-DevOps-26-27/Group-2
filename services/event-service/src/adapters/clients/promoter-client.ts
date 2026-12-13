import { DependencyUnavailableError } from '../../application/errors.js';
import type { PromoterClient } from '../../application/ports.js';
import type { HttpTransport } from './http-client.js';

/**
 * Client for the Promoter service (Group 2): a promoter exists when `GET /promoters/{id}` is 200.
 * Called on the promoter service's internal listener, where the transport's `X-Service-Name: events`
 * identifies us (no user token is forwarded).
 */
export class HttpPromoterClient implements PromoterClient {
  static readonly TIMEOUT_MS = 2_000;

  constructor(private readonly transport: HttpTransport) {}

  async isPromoter(userId: string): Promise<boolean> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/promoters/${encodeURIComponent(userId)}`,
    });
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    throw new DependencyUnavailableError(
      'promoter-service',
      new Error(`unexpected status ${res.status}`),
    );
  }
}
