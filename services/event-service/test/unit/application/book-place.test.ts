import { beforeEach, describe, expect, it } from 'vitest';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { BookPlace } from '../../../src/application/commands/book-place.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  CapacityExceededError,
  EventNotFoundError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

const venue = (placeId: string, capacity: number) =>
  Venue.of({ placeId, name: `Venue ${placeId}`, city: 'Lisboa', capacity });

describe('BookPlace', () => {
  const draft = aDraft({
    maxTickets: 100,
    startDateTime: new Date('2027-01-10T20:00:00Z'),
    endDateTime: new Date('2027-01-10T23:00:00Z'),
  });
  let places: FakePlaces;
  let store: InMemoryEvents;
  let command: BookPlace;

  const setup = (...events: ReturnType<typeof aDraft>[]) => {
    store = new InMemoryEvents(...events);
    command = new BookPlace(
      store,
      store.unitOfWork(),
      new IntegrationEventMapper(),
      places,
      new BookingFlow(places, new SilentLogger()),
    );
  };

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set('v1', venue('v1', 100));
    setup(draft);
  });

  it('first booking: books the event days, saves the place and returns it', async () => {
    const result = await command.execute(draft.eventId, 'promoter-1', 'v1');

    expect(places.bookCalls).toEqual([
      {
        eventId: draft.eventId,
        promoterId: 'promoter-1',
        venueId: 'v1',
        days: { firstDay: '2027-01-10', lastDay: '2027-01-10' },
      },
    ]);
    expect(places.bookCalls[0]?.replacesBookingId).toBeUndefined();
    expect(result).toEqual({
      eventId: draft.eventId,
      placeId: 'v1',
      reservationId: 'booking-new',
      placeName: 'Venue v1',
      city: 'Lisboa',
    });
    expect(store.get(draft.eventId).reservationId).toBe('booking-new');
    expect(store.outbox).toEqual([]);
    expect(places.cancelCalls).toEqual([]);
  });

  it('404 when the event does not exist', async () => {
    await expect(command.execute('missing', 'promoter-1', 'v1')).rejects.toThrow(
      EventNotFoundError,
    );
    expect(places.bookCalls).toHaveLength(0);
  });

  it('403 when the caller is not the owner, without calling Places', async () => {
    await expect(command.execute(draft.eventId, 'other', 'v1')).rejects.toThrow(NotEventOwnerError);
    expect(places.getVenueCalls).toHaveLength(0);
    expect(places.bookCalls).toHaveLength(0);
  });

  it('409 when the event is not a DRAFT, and no booking is requested', async () => {
    const published = anEvent();
    setup(published);
    await expect(command.execute(published.eventId, 'promoter-1', 'v1')).rejects.toThrow(
      InvalidEventStateError,
    );
    expect(places.bookCalls).toHaveLength(0);
  });

  it('409 (not 503) for a non-DRAFT even when Places is down: Places is never called', async () => {
    const published = anEvent();
    setup(published);
    places.failure = new DependencyUnavailableError('places');
    await expect(command.execute(published.eventId, 'promoter-1', 'v1')).rejects.toThrow(
      InvalidEventStateError,
    );
    expect(places.getVenueCalls).toHaveLength(0);
  });

  it('409 when capacity < maxTickets, and no booking is requested', async () => {
    places.venues.set('small', venue('small', 99));
    await expect(command.execute(draft.eventId, 'promoter-1', 'small')).rejects.toThrow(
      CapacityExceededError,
    );
    expect(places.bookCalls).toHaveLength(0);
    expect(store.updateCount).toBe(0);
  });

  it.each([
    ['409', new PlacesRefusedError('conflict', 'days-taken', 'taken')],
    ['422', new PlacesRefusedError('unprocessable', 'invalid', 'invalid')],
    ['503', new DependencyUnavailableError('places')],
  ])(
    'Places refuses the booking (%s): the error propagates, nothing saved or compensated',
    async (_n, error) => {
      places.bookFailure = error;
      await expect(command.execute(draft.eventId, 'promoter-1', 'v1')).rejects.toBe(error);
      expect(store.updateCount).toBe(0);
      expect(places.cancelCalls).toEqual([]);
    },
  );

  it('unknown venue: PlacesRefusedError (422) before any booking', async () => {
    await expect(command.execute(draft.eventId, 'promoter-1', 'nope')).rejects.toThrow(
      PlacesRefusedError,
    );
    expect(places.bookCalls).toHaveLength(0);
  });

  it('Places down when reading the venue: DependencyUnavailableError, no booking', async () => {
    places.failure = new DependencyUnavailableError('places');
    await expect(command.execute(draft.eventId, 'promoter-1', 'v1')).rejects.toThrow(
      DependencyUnavailableError,
    );
    expect(places.bookCalls).toHaveLength(0);
  });

  it('first booking, save fails: the new booking is cancelled (compensation)', async () => {
    const failure = new Error('db down');
    store.updateFailure = failure;
    await expect(command.execute(draft.eventId, 'promoter-1', 'v1')).rejects.toBe(failure);
    expect(places.cancelCalls).toEqual(['booking-new']);
  });

  it('Rebooking: sends replacesBookingId and never compensates', async () => {
    const withBooking = aDraft({
      maxTickets: 100,
      placeId: 'v0',
      reservationId: 'booking-old',
      placeName: 'Old',
      city: 'Porto',
    });
    setup(withBooking);
    places.nextBookingId = 'booking-2';

    const result = await command.execute(withBooking.eventId, 'promoter-1', 'v1');

    expect(places.bookCalls[0]?.replacesBookingId).toBe('booking-old');
    expect(result).toMatchObject({ placeId: 'v1', reservationId: 'booking-2' });
    expect(places.cancelCalls).toEqual([]);
  });

  it('Rebooking, save keeps failing: retried, never cancelled', async () => {
    const withBooking = aDraft({
      maxTickets: 100,
      placeId: 'v0',
      reservationId: 'booking-old',
      placeName: 'Old',
      city: 'Porto',
    });
    setup(withBooking);
    store.updateFailure = new Error('db down');

    await expect(command.execute(withBooking.eventId, 'promoter-1', 'v1')).rejects.toThrow(
      'db down',
    );
    expect(places.bookCalls).toHaveLength(1);
    expect(places.cancelCalls).toEqual([]);
  });
});
