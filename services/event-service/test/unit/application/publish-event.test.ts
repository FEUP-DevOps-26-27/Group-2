import { beforeEach, describe, expect, it } from 'vitest';
import { PublishEvent } from '../../../src/application/commands/publish-event.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  CapacityExceededError,
  EventAlreadyStartedError,
  EventNotFoundError,
  InvalidEventStateError,
  NoPlaceBookedError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import type { Event } from '../../../src/domain/event.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents } from '../../support/fakes.js';

const NOW = new Date('2027-01-01T12:00:00Z');

const bookedDraft = (overrides: Parameters<typeof aDraft>[0] = {}) =>
  aDraft({
    maxTickets: 100,
    placeId: 'venue-1',
    reservationId: 'booking-1',
    placeName: 'Old name',
    city: 'Old city',
    startDateTime: new Date('2027-01-10T20:00:00Z'),
    endDateTime: new Date('2027-01-10T23:00:00Z'),
    ...overrides,
  });

describe('PublishEvent', () => {
  let places: FakePlaces;
  let store: InMemoryEvents;
  let command: PublishEvent;

  const setup = (...events: Event[]) => {
    store = new InMemoryEvents(...events);
    command = new PublishEvent(
      store,
      store.unitOfWork(),
      new IntegrationEventMapper(),
      places,
      () => NOW,
    );
  };

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set(
      'venue-1',
      Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 }),
    );
  });

  it('publishes, refreshes name and city from Places and writes EventPublished', async () => {
    const draft = bookedDraft();
    setup(draft);

    await command.execute(draft.eventId, 'promoter-1');

    const saved = store.get(draft.eventId);
    expect(saved.status).toBe('PUBLISHED');
    expect(saved.booking).toMatchObject({ placeName: 'Coliseu', city: 'Porto' });
    expect(saved.version).toBe(1);
    expect(places.getVenueCalls).toEqual(['venue-1']);
    expect(store.outbox).toHaveLength(1);
    expect(store.outbox[0]).toMatchObject({
      type: 'EventPublished',
      payload: {
        type: 'EventPublished',
        payload: {
          eventId: draft.eventId,
          promoterId: 'promoter-1',
          maxTickets: 100,
          placeId: 'venue-1',
          reservationId: 'booking-1',
        },
      },
    });
  });

  it('404 when the event does not exist', async () => {
    setup();
    await expect(command.execute('missing', 'promoter-1')).rejects.toThrow(EventNotFoundError);
  });

  it('403 when the caller is not the owner, without calling Places', async () => {
    const draft = bookedDraft();
    setup(draft);
    await expect(command.execute(draft.eventId, 'other')).rejects.toThrow(NotEventOwnerError);
    expect(places.getVenueCalls).toEqual([]);
  });

  it.each([
    ['not a DRAFT', () => anEvent(), InvalidEventStateError],
    ['without a booked place', () => aDraft(), NoPlaceBookedError],
    [
      'that has already started',
      () =>
        bookedDraft({
          startDateTime: new Date('2027-01-01T12:00:00Z'),
          endDateTime: new Date('2027-01-01T23:00:00Z'),
        }),
      EventAlreadyStartedError,
    ],
  ] as const)('409 for an event %s, without calling Places', async (_case, make, error) => {
    const event = make();
    setup(event);
    await expect(command.execute(event.eventId, 'promoter-1')).rejects.toThrow(error);
    expect(places.getVenueCalls).toEqual([]);
    expect(store.outbox).toEqual([]);
  });

  it('409 when the place holds fewer people than maxTickets; nothing is saved', async () => {
    const draft = bookedDraft({ maxTickets: 1000 });
    setup(draft);
    await expect(command.execute(draft.eventId, 'promoter-1')).rejects.toThrow(
      CapacityExceededError,
    );
    expect(store.get(draft.eventId).status).toBe('DRAFT');
    expect(store.outbox).toEqual([]);
  });

  it('422 when Places does not know the booked venue', async () => {
    const draft = bookedDraft({ placeId: 'unknown-venue' });
    setup(draft);
    await expect(command.execute(draft.eventId, 'promoter-1')).rejects.toThrow(PlacesRefusedError);
    expect(store.get(draft.eventId).status).toBe('DRAFT');
  });

  it('503 when Places is unavailable; nothing is saved', async () => {
    const draft = bookedDraft();
    setup(draft);
    places.failure = new DependencyUnavailableError('places');
    await expect(command.execute(draft.eventId, 'promoter-1')).rejects.toThrow(
      DependencyUnavailableError,
    );
    expect(store.get(draft.eventId).status).toBe('DRAFT');
    expect(store.outbox).toEqual([]);
  });
});
