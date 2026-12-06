import { z } from 'zod';
import { DependencyUnavailableError } from '../../application/errors.js';
import type { TicketsClient } from '../../application/ports.js';
import type { HttpTransport } from './http-client.js';

// Wire shape of Tickets (Group 3): best guess, all in this file.
const ticketsSoldSchema = z.looseObject({
  eventId: z.string().min(1).optional(),
  ticketsSold: z.number().int().nonnegative(),
});

/** Anti-corruption layer for Tickets (Group 3). */
export class HttpTicketsClient implements TicketsClient {
  static readonly TIMEOUT_MS = 2_000;

  constructor(private readonly transport: HttpTransport) {}

  async ticketsSold(eventId: string): Promise<number> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/events/${encodeURIComponent(eventId)}/tickets-sold`,
    });
    if (res.status === 404) return 0;
    if (res.status !== 200) {
      throw new DependencyUnavailableError('tickets', new Error(`unexpected status ${res.status}`));
    }
    const parsed = ticketsSoldSchema.safeParse(res.body);
    if (!parsed.success) throw new DependencyUnavailableError('tickets', parsed.error);
    return parsed.data.ticketsSold;
  }
}
