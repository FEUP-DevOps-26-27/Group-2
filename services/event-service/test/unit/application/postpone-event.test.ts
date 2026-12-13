import { beforeEach, describe, expect, it } from 'vitest';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { PostponeEvent } from '../../../src/application/commands/postpone-event.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  EventNotFoundError,
  InvalidEventDataError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import type { Event } from '../../../src/domain/event.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

const NOW = new Date('2027-01-01T12:00:00Z');
const d = (iso: string) => new Date(iso);

// The event is booked for 2027-01-10 (20:00–23:00 UTC, the same day in Lisbon).
const published = () =>
  anEvent({
    placeId: 'venue-1',
    reservationId: 'booking-old',
    startDateTime: d('2027-01-10T20:00:00Z'),
    endDateTime: d('2027-01-10T23:00:00Z'),
  });

describe('PostponeEvent', () => {
  let places: FakePlaces;
  let store: InMemoryEvents;
  let command: PostponeEvent;

  const setup = (...events: Event[]) => {
    store = new InMemoryEvents(...events);
    command = new PostponeEvent(
      store,
      store.unitOfWork(),
      new IntegrationEventMapper(),
      new BookingFlow(places, new SilentLogger()),
      () => NOW,
    );
  };

  beforeEach(() => {
    places = new FakePlaces();
  });

  it('time-only change: new dates saved, same booking, no call to Places, EventPostponed', async () => {
    const event = published();
    setup(event);

    await command.execute(
      event.eventId,
      'promoter-1',
      d('2027-01-10T21:00:00Z'),
      d('2027-01-10T23:30:00Z'),
    );

    const saved = store.get(event.eventId).toSnapshot();
    expect(saved).toMatchObject({
      status: 'PUBLISHED',
      startDateTime: d('2027-01-10T21:00:00Z'),
      endDateTime: d('2027-01-10T23:30:00Z'),
      reservationId: 'booking-old',
    });
    expect(places.bookCalls).toEqual([]);
    expect(store.outbox).toHaveLength(1);
    expect(store.outbox[0]).toMatchObject({
      type: 'EventPostponed',
      payload: {
        payload: {
          eventId: event.eventId,
          reservationId: 'booking-old',
          newStartDateTime: '2027-01-10T21:00:00.000Z',
          newEndDateTime: '2027-01-10T23:30:00.000Z',
        },
      },
    });
  });

  it('day change: Rebooking of the same venue for the new days, new booking id saved', async () => {
    const event = published();
    setup(event);
    places.nextBookingId = 'booking-new';

    await command.execute(
      event.eventId,
      'promoter-1',
      d('2027-02-14T20:00:00Z'),
      d('2027-02-15T01:00:00Z'),
    );

    expect(places.bookCalls).toEqual([
      {
        eventId: event.eventId,
        promoterId: 'promoter-1',
        venueId: 'venue-1',
        days: { firstDay: '2027-02-14', lastDay: '2027-02-15' },
        replacesBookingId: 'booking-old',
      },
    ]);
    const saved = store.get(event.eventId).toSnapshot();
    expect(saved).toMatchObject({
      status: 'PUBLISHED',
      startDateTime: d('2027-02-14T20:00:00Z'),
      endDateTime: d('2027-02-15T01:00:00Z'),
      reservationId: 'booking-new',
    });
    expect(store.outbox.map((m) => m.type)).toEqual(['EventPostponed']);
    expect(store.outbox[0]).toMatchObject({
      payload: { payload: { reservationId: 'booking-new' } },
    });
    expect(places.cancelCalls).toEqual([]);
  });

  it.each([
    ['409', new PlacesRefusedError('conflict', 'days-taken', 'taken')],
    ['422', new PlacesRefusedError('unprocessable', 'invalid', 'invalid')],
    ['503', new DependencyUnavailableError('places')],
  ])('%s when Places refuses or fails the Rebooking; nothing is saved', async (_status, error) => {
    const event = published();
    setup(event);
    places.bookFailure = error;

    await expect(
      command.execute(
        event.eventId,
        'promoter-1',
        d('2027-02-14T20:00:00Z'),
        d('2027-02-14T23:00:00Z'),
      ),
    ).rejects.toBe(error);

    const saved = store.get(event.eventId).toSnapshot();
    expect(saved.startDateTime).toEqual(d('2027-01-10T20:00:00Z'));
    expect(saved.reservationId).toBe('booking-old');
    expect(store.outbox).toEqual([]);
  });

  it('400 when newStartDateTime is not before newEndDateTime, before loading the event', async () => {
    setup();
    await expect(
      command.execute(
        'missing',
        'promoter-1',
        d('2027-01-10T23:00:00Z'),
        d('2027-01-10T20:00:00Z'),
      ),
    ).rejects.toThrow(InvalidEventDataError);
  });

  it('400 when newEndDateTime is not in the future, without calling Places', async () => {
    const event = published();
    setup(event);
    await expect(
      command.execute(
        event.eventId,
        'promoter-1',
        d('2026-12-20T20:00:00Z'),
        d('2026-12-20T23:00:00Z'),
      ),
    ).rejects.toThrow(InvalidEventDataError);
    expect(places.bookCalls).toEqual([]);
  });

  it('404 when the event does not exist', async () => {
    setup();
    await expect(
      command.execute(
        'missing',
        'promoter-1',
        d('2027-02-14T20:00:00Z'),
        d('2027-02-14T23:00:00Z'),
      ),
    ).rejects.toThrow(EventNotFoundError);
  });

  it('403 when the caller is not the owner, without calling Places', async () => {
    const event = published();
    setup(event);
    await expect(
      command.execute(event.eventId, 'other', d('2027-02-14T20:00:00Z'), d('2027-02-14T23:00:00Z')),
    ).rejects.toThrow(NotEventOwnerError);
    expect(places.bookCalls).toEqual([]);
  });

  it.each([
    ['DRAFT', () => aDraft()],
    ['CANCELLED', () => anEvent({ status: 'CANCELLED' })],
    ['COMPLETED', () => anEvent({ status: 'COMPLETED' })],
  ] as const)('409 for a %s event, without calling Places', async (_status, make) => {
    const event = make();
    setup(event);
    await expect(
      command.execute(
        event.eventId,
        'promoter-1',
        d('2027-02-14T20:00:00Z'),
        d('2027-02-14T23:00:00Z'),
      ),
    ).rejects.toThrow(InvalidEventStateError);
    expect(places.bookCalls).toEqual([]);
    expect(store.outbox).toEqual([]);
  });
});
