import { z } from 'zod';
import { DependencyUnavailableError } from '../../application/errors.js';
import type { TicketsClient } from '../../application/ports.js';
import type { HttpTransport } from './http-client.js';

// Group 3's `GET /ticketing/events/{eventId}/sales`, confirmed by Group 3 on 2026-12-09. The answer
// also carries `maxTickets` and `ticketTypes`; `taken` (sold - returned + held) is the only field we
// need. A 404 means Group 3 has no record of the event, so nothing is taken. A 5xx or a timeout
// throws, and the change is refused, as Group 3 asked: never assume 0.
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
