import { beforeEach, describe, expect, it } from 'vitest';
import { DeleteEvent } from '../../../src/application/commands/delete-event.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import {
  EventNotFoundError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import type { EventStatus } from '../../../src/domain/event-lifecycle.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents } from '../../support/fakes.js';

describe('DeleteEvent', () => {
  const draft = aDraft();
  const bookedDraft = aDraft({
    placeId: 'venue-1',
    reservationId: 'booking-1',
    placeName: 'Coliseu',
    city: 'Porto',
  });
  let places: FakePlaces;
  let store: InMemoryEvents;
  let command: DeleteEvent;

  const setup = (...events: ReturnType<typeof aDraft>[]) => {
    store = new InMemoryEvents(...events);
    command = new DeleteEvent(store, store.unitOfWork(), places);
  };

  beforeEach(() => {
    places = new FakePlaces();
    setup(draft, bookedDraft);
  });

  it('deletes a DRAFT without a booking, without calling Places', async () => {
    await command.execute(draft.eventId, 'promoter-1');
    expect(store.has(draft.eventId)).toBe(false);
    expect(places.cancelCalls).toEqual([]);
  });

  it('deletes a DRAFT with a booking after cancelling the booking with Places', async () => {
    await command.execute(bookedDraft.eventId, 'promoter-1');
    expect(places.cancelCalls).toEqual(['booking-1']);
    expect(store.has(bookedDraft.eventId)).toBe(false);
  });

  it('503 when Places is unavailable: the event is kept', async () => {
    places.cancelBooking = () => Promise.reject(new DependencyUnavailableError('places'));
    await expect(command.execute(bookedDraft.eventId, 'promoter-1')).rejects.toThrow(
      DependencyUnavailableError,
    );
    expect(store.has(bookedDraft.eventId)).toBe(true);
  });

  it('404 when the event does not exist', async () => {
    await expect(command.execute('missing', 'promoter-1')).rejects.toThrow(EventNotFoundError);
  });

  it('403 when the caller is not the owner, without calling Places', async () => {
    await expect(command.execute(bookedDraft.eventId, 'other')).rejects.toThrow(NotEventOwnerError);
    expect(places.cancelCalls).toEqual([]);
    expect(store.has(bookedDraft.eventId)).toBe(true);
  });

  it.each<EventStatus>(['PUBLISHED', 'CANCELLED', 'COMPLETED'])(
    '409 for a %s event, without calling Places',
    async (status) => {
      const event = anEvent({ status });
      setup(event);
      await expect(command.execute(event.eventId, 'promoter-1')).rejects.toThrow(
        InvalidEventStateError,
      );
      expect(places.cancelCalls).toEqual([]);
      expect(store.has(event.eventId)).toBe(true);
    },
  );
});
