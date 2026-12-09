import { z } from 'zod';
import { DependencyUnavailableError } from '../../application/errors.js';
import type { TicketsClient } from '../../application/ports.js';
import type { HttpTransport } from './http-client.js';

// Provisional, from Group 3's report (no OpenAPI yet): to confirm with Group 3.
const salesSchema = z.looseObject({ taken: z.number().int().nonnegative() });

/** Anti-corruption layer for Tickets (Group 3). */
export class HttpTicketsClient implements TicketsClient {
  static readonly TIMEOUT_MS = 2_000;

  constructor(private readonly transport: HttpTransport) {}

  async ticketsTaken(eventId: string): Promise<number> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/ticketing/events/${encodeURIComponent(eventId)}/sales`,
    });
    if (res.status === 404) return 0;
    if (res.status !== 200) {
      throw new DependencyUnavailableError('tickets', new Error(`unexpected status ${res.status}`));
    }
    const parsed = salesSchema.safeParse(res.body);
    if (!parsed.success) throw new DependencyUnavailableError('tickets', parsed.error);
    return parsed.data.taken;
  }
}
