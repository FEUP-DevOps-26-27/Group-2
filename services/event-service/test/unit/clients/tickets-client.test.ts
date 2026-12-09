import { describe, expect, it } from 'vitest';
import { HttpTicketsClient } from '../../../src/adapters/clients/tickets-client.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { FakeTransport } from '../../support/fake-transport.js';

function setup() {
  const transport = new FakeTransport();
  return { transport, client: new HttpTicketsClient(transport) };
}

describe('HttpTicketsClient', () => {
  it('ticketsTaken: GET /ticketing/events/{id}/sales', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 200,
      body: { eventId: 'e/1', maxTickets: 100, taken: 42, ticketTypes: [] },
    });
    expect(await client.ticketsTaken('e/1')).toBe(42);
    expect(transport.requests[0]).toEqual({
      method: 'GET',
      path: '/ticketing/events/e%2F1/sales',
    });
  });

  it('404 -> 0', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 404, body: null });
    expect(await client.ticketsTaken('e1')).toBe(0);
  });

  it('malformed body -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { taken: -1 } });
    const err = await client.ticketsTaken('e1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DependencyUnavailableError);
    expect(err).toMatchObject({ dependency: 'tickets' });
  });

  it('unexpected status -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 403, body: null });
    await expect(client.ticketsTaken('e1')).rejects.toBeInstanceOf(DependencyUnavailableError);
  });

  it('transport error is propagated unchanged', async () => {
    const { transport, client } = setup();
    const failure = new DependencyUnavailableError('tickets');
    transport.respond(failure);
    await expect(client.ticketsTaken('e1')).rejects.toBe(failure);
  });
});
