import { describe, expect, it } from 'vitest';
import { HttpPlacesClient } from '../../../src/adapters/clients/places-client.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { BookingDays } from '../../../src/domain/event-schedule.js';
import { Venue } from '../../../src/domain/place.js';
import { FakeTransport } from '../../support/fake-transport.js';

const days = BookingDays.between(
  new Date('2027-03-01T20:00:00Z'),
  new Date('2027-03-02T10:00:00Z'),
);
const venueBody = {
  id: 'v1',
  name: 'Coliseu',
  address: { street: 'Rua 1', postalCode: '4000-001', city: 'Porto' },
  capacity: 100,
  pricePerDay: '800.00',
  listed: true,
};

function setup() {
  const transport = new FakeTransport();
  return { transport, client: new HttpPlacesClient(transport) };
}

describe('HttpPlacesClient', () => {
  it('getVenue: GET /venues/{id} -> Venue', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { ...venueBody, extra: 1 } });
    const venue = await client.getVenue('v/1');
    expect(transport.requests[0]).toEqual({ method: 'GET', path: '/venues/v%2F1' });
    expect(venue).toEqual(
      Venue.of({ placeId: 'v1', name: 'Coliseu', city: 'Porto', capacity: 100 }),
    );
  });

  it('getVenue: 404 -> PlacesRefusedError unprocessable unknown-venue', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 404, body: null });
    await expect(client.getVenue('v1')).rejects.toMatchObject({
      name: 'PlacesRefusedError',
      kind: 'unprocessable',
      code: 'unknown-venue',
    });
  });

  it('searchVenues: GET /venues with the date range and filters', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 200,
      body: [
        { ...venueBody, rating: 4.5 },
        { ...venueBody, id: 'v2' },
      ],
    });
    const offers = await client.searchVenues({ days, minCapacity: 50, city: 'Porto' });
    expect(transport.requests[0]).toEqual({
      method: 'GET',
      path: '/venues',
      query: { from: '2027-03-01', to: '2027-03-02', days: 2, minCapacity: 50, city: 'Porto' },
    });
    expect(offers.map((o) => [o.venue.placeId, o.rating])).toEqual([
      ['v1', 4.5],
      ['v2', null],
    ]);
  });

  it('searchVenues: counts days inclusively (3 days)', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: [] });
    const three = BookingDays.between(
      new Date('2027-03-01T20:00:00Z'),
      new Date('2027-03-03T10:00:00Z'),
    );
    await client.searchVenues({ days: three, minCapacity: 1 });
    expect(transport.requests[0]?.query?.days).toBe(3);
  });

  it('book: POST /bookings -> bookingId', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 201, body: { id: 'b1', other: true } });
    const id = await client.book({
      eventId: 'e1',
      promoterId: 'u1',
      venueId: 'v1',
      days,
      replacesBookingId: 'b0',
    });
    expect(id).toBe('b1');
    expect(transport.requests[0]).toEqual({
      method: 'POST',
      path: '/bookings',
      body: {
        eventId: 'e1',
        promoterId: 'u1',
        venueId: 'v1',
        firstDay: '2027-03-01',
        lastDay: '2027-03-02',
        replacesBookingId: 'b0',
      },
    });
  });

  it('book: no replacesBookingId key when undefined', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 201, body: { id: 'b1' } });
    await client.book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days });
    expect(transport.requests[0]?.body).not.toHaveProperty('replacesBookingId');
  });

  it('book: 409 problem -> PlacesRefusedError conflict with code from type', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 409,
      body: {
        type: '/problems/days-taken',
        title: 'Conflict',
        detail: 'Days taken',
      },
    });
    const err = await client
      .book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlacesRefusedError);
    expect(err).toMatchObject({ kind: 'conflict', code: 'days-taken', message: 'Days taken' });
  });

  it('book: 422 with urn type and only a title', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 422,
      body: { type: 'urn:places:unknown-venue', title: 'Unknown' },
    });
    await expect(
      client.book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days }),
    ).rejects.toMatchObject({
      kind: 'unprocessable',
      code: 'unknown-venue',
      message: 'Unknown',
    });
  });

  it('book: 409 without a usable body -> booking-refused', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 409, body: null });
    await expect(
      client.book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days }),
    ).rejects.toMatchObject({
      kind: 'conflict',
      code: 'booking-refused',
    });
  });

  it('book: problem type about:blank -> booking-refused', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 409, body: { type: 'about:blank', title: 'Conflict' } });
    await expect(
      client.book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days }),
    ).rejects.toMatchObject({
      kind: 'conflict',
      code: 'booking-refused',
      message: 'Conflict',
    });
  });

  it('cancelBooking: DELETE; 204, 200 and 404 are success', async () => {
    const { transport, client } = setup();
    transport.respond(
      { status: 204, body: null },
      { status: 200, body: null },
      { status: 404, body: null },
    );
    await client.cancelBooking('b/1');
    await client.cancelBooking('b1');
    await client.cancelBooking('b1');
    expect(transport.requests[0]).toEqual({ method: 'DELETE', path: '/bookings/b%2F1' });
  });

  it('cancelBooking: 409 booking-ended is success, any other 409 is not', async () => {
    const { transport, client } = setup();
    transport.respond(
      { status: 409, body: { type: '/problems/booking-ended', title: 'Booking ended' } },
      { status: 409, body: { type: '/problems/days-taken', title: 'Conflict' } },
    );
    await client.cancelBooking('b1');
    await expect(client.cancelBooking('b1')).rejects.toBeInstanceOf(DependencyUnavailableError);
  });

  it('searchVenues: a venue without a rating offers null', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: [venueBody] });
    const [offer] = await client.searchVenues({ days, minCapacity: 1 });
    expect(offer?.rating).toBeNull();
  });

  it('findCurrentBooking: first item, or null when empty', async () => {
    const { transport, client } = setup();
    transport.respond(
      { status: 200, body: [{ id: 'b1', venueId: 'v1', x: 1 }] },
      { status: 200, body: [] },
    );
    expect(await client.findCurrentBooking('e1')).toEqual({ bookingId: 'b1', venueId: 'v1' });
    expect(await client.findCurrentBooking('e1')).toBeNull();
    expect(transport.requests[0]).toEqual({
      method: 'GET',
      path: '/bookings',
      query: { eventId: 'e1' },
    });
  });

  it('malformed body -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 200,
      body: { ...venueBody, capacity: '100' },
    });
    const err = await client.getVenue('v1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DependencyUnavailableError);
    expect(err).toMatchObject({ dependency: 'places' });
  });

  it('unexpected status -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 400, body: null });
    await expect(
      client.book({ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days }),
    ).rejects.toBeInstanceOf(DependencyUnavailableError);
  });

  it('transport error is propagated unchanged', async () => {
    const { transport, client } = setup();
    const failure = new DependencyUnavailableError('places');
    transport.respond(failure);
    await expect(client.getVenue('v1')).rejects.toBe(failure);
  });
});
