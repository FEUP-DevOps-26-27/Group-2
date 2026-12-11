import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMockApp } from '@group2/mocks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ResilientHttpClient } from '../../src/adapters/clients/http-client.js';
import { HttpPlacesClient } from '../../src/adapters/clients/places-client.js';
import { HttpReviewsClient } from '../../src/adapters/clients/reviews-client.js';
import { HttpTicketsClient } from '../../src/adapters/clients/tickets-client.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../src/application/errors.js';
import type { Dependency } from '../../src/application/errors.js';
import { createLogger } from '../../src/shared/logger.js';

// The real clients against the real mocks app over HTTP. No database.
const PORTO_500 = '11111111-1111-4111-8111-111111111111';
const LISBON_2000 = '22222222-2222-4222-8222-222222222222';
const PROMOTER = 'c0ffee00-0000-4000-8000-000000000001';
const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

describe('clients against the mocks app', () => {
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createMockApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function transport(dependency: Dependency, path: string, timeoutMs: number, small = false) {
    return new ResilientHttpClient({
      dependency,
      baseUrl: `${origin}${path}`,
      timeoutMs,
      logger,
      ...(small
        ? {
            breaker: {
              errorThresholdPercentage: 50,
              volumeThreshold: 2,
              resetTimeoutMs: 60_000,
              rollingCountTimeoutMs: 60_000,
            },
          }
        : {}),
    });
  }

  const day = (d: string) => ({ firstDay: d, lastDay: d });

  it('getVenue returns the seeded venue', async () => {
    const places = new HttpPlacesClient(transport('places', '/places', 2_000));
    const venue = await places.getVenue(PORTO_500);
    expect(venue.placeId).toBe(PORTO_500);
    expect(venue.capacity).toBe(500);
  });

  it('book, rebook and findCurrentBooking', async () => {
    const places = new HttpPlacesClient(transport('places', '/places', 2_000));
    const first = await places.book({
      eventId: 'ev-1',
      promoterId: PROMOTER,
      venueId: PORTO_500,
      days: day('2027-01-10'),
    });
    const second = await places.book({
      eventId: 'ev-1',
      promoterId: PROMOTER,
      venueId: LISBON_2000,
      days: day('2027-01-10'),
      replacesBookingId: first,
    });
    expect(second).not.toBe(first);
    expect(await places.findCurrentBooking('ev-1')).toEqual({
      bookingId: second,
      venueId: LISBON_2000,
    });
  });

  it('a second event on the same days is refused with days-taken', async () => {
    const places = new HttpPlacesClient(transport('places', '/places', 2_000));
    await places.book({
      eventId: 'ev-a',
      promoterId: PROMOTER,
      venueId: PORTO_500,
      days: day('2027-03-01'),
    });
    const err = await places
      .book({
        eventId: 'ev-b',
        promoterId: PROMOTER,
        venueId: PORTO_500,
        days: day('2027-03-01'),
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlacesRefusedError);
    expect((err as PlacesRefusedError).code).toBe('days-taken');
  });

  it('tickets and reviews round trips', async () => {
    await fetch(`${origin}/tickets/__mock/tickets-taken/ev-t`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taken: 7 }),
    });
    const tickets = new HttpTicketsClient(transport('tickets', '/tickets', 2_000));
    expect(await tickets.ticketsTaken('ev-t')).toBe(7);
    expect(await tickets.ticketsTaken('ev-without-sales')).toBe(0);

    const reviews = new HttpReviewsClient(transport('reviews', '/reviews', 2_000));
    const rating = await reviews.getEventRating('ev-t', true);
    expect(rating.averageRating).toBe(4.2);
    expect(rating.reviews).toHaveLength(2);
  });

  it('opens the breaker while Places fails, then rejects with DependencyUnavailableError', async () => {
    const http = transport('places', '/places', 2_000, true);
    const places = new HttpPlacesClient(http);
    await fetch(`${origin}/__mock/faults/places`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'fail' }),
    });
    const errors: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      errors.push(await places.getVenue(PORTO_500).catch((e: unknown) => e));
    }
    expect(http.state).toBe('open');
    expect(errors.every((e) => e instanceof DependencyUnavailableError)).toBe(true);
  });
});
