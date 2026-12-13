import { beforeEach, describe, expect, it } from 'vitest';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import {
  UpdateEvent,
  type UpdateEventInput,
} from '../../../src/application/commands/update-event.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  CapacityExceededError,
  EventNotFoundError,
  InvalidEventDataError,
  InvalidEventStateError,
  NotEventOwnerError,
  TicketsAlreadySoldError,
} from '../../../src/domain/errors.js';
import type { Event } from '../../../src/domain/event.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, FakeTickets, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

// The current venue holds 500 people; the other one 1000.
const CURRENT = Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 });
const OTHER = Venue.of({ placeId: 'venue-2', name: 'Altice', city: 'Lisboa', capacity: 1000 });

const input = (overrides: Partial<UpdateEventInput> = {}): UpdateEventInput => ({
  title: 'Concert',
  description: 'A concert',
  category: 'MUSIC',
  maxTickets: 100,
  ...overrides,
});

const published = () => anEvent({ placeId: 'venue-1', reservationId: 'booking-old' });
const bookedDraft = () =>
  aDraft({ placeId: 'venue-1', reservationId: 'booking-old', placeName: 'Coliseu', city: 'Porto' });

describe('UpdateEvent', () => {
  let places: FakePlaces;
  let tickets: FakeTickets;
  let store: InMemoryEvents;
  let command: UpdateEvent;

  const setup = (...events: Event[]) => {
    store = new InMemoryEvents(...events);
    command = new UpdateEvent(
      store,
      store.unitOfWork(),
      new IntegrationEventMapper(),
      places,
      tickets,
      new BookingFlow(places, new SilentLogger()),
    );
  };

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set('venue-1', CURRENT);
    places.venues.set('venue-2', OTHER);
    tickets = new FakeTickets();
  });

  describe('DRAFT', () => {
    it('without a place: saves the new details, calls no other group, writes no message', async () => {
      const draft = aDraft();
      setup(draft);

      await command.execute(
        draft.eventId,
        'promoter-1',
        input({ title: 'New', category: 'THEATER', maxTickets: 300, minAge: 12 }),
      );

      expect(store.get(draft.eventId).toSnapshot()).toMatchObject({
        title: 'New',
        category: 'THEATER',
        maxTickets: 300,
        minAge: 12,
        status: 'DRAFT',
      });
      expect(places.getVenueCalls).toEqual([]);
      expect(tickets.calls).toEqual([]);
      expect(store.outbox).toEqual([]);
    });

    it('a first place: Booking with Places, the booking is kept, no message', async () => {
      const draft = aDraft();
      setup(draft);

      await command.execute(draft.eventId, 'promoter-1', input({ placeId: 'venue-2' }));

      expect(places.bookCalls).toHaveLength(1);
      expect(places.bookCalls[0]).toMatchObject({ venueId: 'venue-2', promoterId: 'promoter-1' });
      expect(places.bookCalls[0]?.replacesBookingId).toBeUndefined();
      expect(store.get(draft.eventId).booking).toMatchObject({
        placeId: 'venue-2',
        reservationId: 'booking-new',
        placeName: 'Altice',
        city: 'Lisboa',
      });
      expect(tickets.calls).toEqual([]);
      expect(store.outbox).toEqual([]);
    });

    it('a booked DRAFT raising maxTickets checks the capacity of its place, not Tickets', async () => {
      const draft = bookedDraft();
      setup(draft);
      await expect(
        command.execute(draft.eventId, 'promoter-1', input({ maxTickets: 600 })),
      ).rejects.toThrow(CapacityExceededError);
      expect(places.getVenueCalls).toEqual(['venue-1']);
      expect(tickets.calls).toEqual([]);
    });
  });

  describe('PUBLISHED', () => {
    it('new title, same place: no other group called, EventUpdated with both values', async () => {
      const event = published();
      setup(event);

      await command.execute(event.eventId, 'promoter-1', input({ title: 'Concert (moved)' }));

      expect(store.get(event.eventId).details.title).toBe('Concert (moved)');
      expect(places.getVenueCalls).toEqual([]);
      expect(tickets.calls).toEqual([]);
      expect(store.outbox).toHaveLength(1);
      expect(store.outbox[0]).toMatchObject({
        type: 'EventUpdated',
        payload: { payload: { eventId: event.eventId, title: 'Concert (moved)', maxTickets: 100 } },
      });
    });

    it('raising maxTickets: capacity checked, Tickets not called, EventUpdated', async () => {
      const event = published();
      setup(event);

      await command.execute(event.eventId, 'promoter-1', input({ maxTickets: 400 }));

      expect(places.getVenueCalls).toEqual(['venue-1']);
      expect(tickets.calls).toEqual([]);
      expect(store.get(event.eventId).details.ticketLimit.value).toBe(400);
      expect(store.outbox.map((m) => m.type)).toEqual(['EventUpdated']);
    });

    it('lowering maxTickets: asks Tickets for the tickets taken and accepts the floor', async () => {
      const event = published();
      setup(event);
      tickets.taken.set(event.eventId, 40);

      await command.execute(event.eventId, 'promoter-1', input({ maxTickets: 40 }));

      expect(tickets.calls).toEqual([event.eventId]);
      expect(store.get(event.eventId).details.ticketLimit.value).toBe(40);
    });

    it('409 when the new maxTickets is below the tickets taken; nothing saved', async () => {
      const event = published();
      setup(event);
      tickets.taken.set(event.eventId, 41);

      await expect(
        command.execute(event.eventId, 'promoter-1', input({ maxTickets: 40 })),
      ).rejects.toThrow(TicketsAlreadySoldError);
      expect(store.get(event.eventId).details.ticketLimit.value).toBe(100);
      expect(store.outbox).toEqual([]);
    });

    it('409 when the new maxTickets exceeds the capacity of the place', async () => {
      const event = published();
      setup(event);
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ maxTickets: 501 })),
      ).rejects.toThrow(CapacityExceededError);
    });

    it('503 when Tickets is unavailable (never assumes 0)', async () => {
      const event = published();
      setup(event);
      tickets.failure = new DependencyUnavailableError('tickets');
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ maxTickets: 40 })),
      ).rejects.toThrow(DependencyUnavailableError);
      expect(store.get(event.eventId).details.ticketLimit.value).toBe(100);
    });

    it('503 when Places is unavailable', async () => {
      const event = published();
      setup(event);
      places.failure = new DependencyUnavailableError('places');
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ maxTickets: 400 })),
      ).rejects.toThrow(DependencyUnavailableError);
    });

    it('new place: Rebooking with Places, EventPlaceChanged, no EventUpdated', async () => {
      const event = published();
      setup(event);
      tickets.taken.set(event.eventId, 10);

      await command.execute(
        event.eventId,
        'promoter-1',
        input({ title: 'New title', placeId: 'venue-2' }),
      );

      expect(tickets.calls).toEqual([event.eventId]);
      expect(places.bookCalls).toHaveLength(1);
      expect(places.bookCalls[0]).toMatchObject({
        venueId: 'venue-2',
        replacesBookingId: 'booking-old',
      });
      const saved = store.get(event.eventId);
      expect(saved.status).toBe('PUBLISHED');
      expect(saved.booking).toMatchObject({ placeId: 'venue-2', reservationId: 'booking-new' });
      expect(store.outbox.map((m) => m.type)).toEqual(['EventPlaceChanged']);
      expect(store.outbox[0]).toMatchObject({
        payload: {
          payload: {
            previousPlaceId: 'venue-1',
            newPlaceId: 'venue-2',
            newReservationId: 'booking-new',
            placeName: 'Altice',
            city: 'Lisboa',
          },
        },
      });
    });

    it('new place too small: 409 before any booking is requested', async () => {
      const event = published();
      setup(event);
      await expect(
        command.execute(
          event.eventId,
          'promoter-1',
          input({ maxTickets: 2000, placeId: 'venue-2' }),
        ),
      ).rejects.toThrow(CapacityExceededError);
      expect(places.bookCalls).toEqual([]);
    });

    it.each([
      ['409', new PlacesRefusedError('conflict', 'days-taken', 'taken')],
      ['422', new PlacesRefusedError('unprocessable', 'invalid', 'invalid')],
    ])('%s when Places refuses the Rebooking; the old place is kept', async (_status, error) => {
      const event = published();
      setup(event);
      places.bookFailure = error;
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ placeId: 'venue-2' })),
      ).rejects.toBe(error);
      expect(store.get(event.eventId).booking?.placeId).toBe('venue-1');
      expect(store.outbox).toEqual([]);
    });

    it('422 when Places does not know the new venue', async () => {
      const event = published();
      setup(event);
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ placeId: 'unknown' })),
      ).rejects.toThrow(PlacesRefusedError);
      expect(places.bookCalls).toEqual([]);
    });
  });

  it('400 for invalid details, before loading the event', async () => {
    setup();
    await expect(
      command.execute('missing', 'promoter-1', input({ category: 'CINEMA' })),
    ).rejects.toThrow(InvalidEventDataError);
  });

  it('404 when the event does not exist', async () => {
    setup();
    await expect(command.execute('missing', 'promoter-1', input())).rejects.toThrow(
      EventNotFoundError,
    );
  });

  it('403 when the caller is not the owner, without calling other groups', async () => {
    const event = published();
    setup(event);
    await expect(
      command.execute(event.eventId, 'other', input({ maxTickets: 40 })),
    ).rejects.toThrow(NotEventOwnerError);
    expect(places.getVenueCalls).toEqual([]);
    expect(tickets.calls).toEqual([]);
  });

  it.each(['CANCELLED', 'COMPLETED'] as const)(
    '409 for a %s event, without calling other groups',
    async (status) => {
      const event = anEvent({ status });
      setup(event);
      await expect(
        command.execute(event.eventId, 'promoter-1', input({ maxTickets: 40 })),
      ).rejects.toThrow(InvalidEventStateError);
      expect(places.getVenueCalls).toEqual([]);
      expect(tickets.calls).toEqual([]);
    },
  );
});
