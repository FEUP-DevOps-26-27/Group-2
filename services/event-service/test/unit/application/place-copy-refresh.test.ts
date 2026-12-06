import { beforeEach, describe, expect, it } from 'vitest';
import {
  ConcurrencyConflictError,
  DependencyUnavailableError,
  PlacesRefusedError,
} from '../../../src/application/errors.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import type {
  ApplicationLogger,
  FallbackRecorder,
  PlacesClient,
  TransactionContext,
  UnitOfWork,
} from '../../../src/application/ports.js';
import type { Dependency } from '../../../src/application/errors.js';
import type { Event } from '../../../src/domain/event.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';

/** In-memory Places: one venue per id; `failure` makes every call throw. */
class FakePlacesClient implements PlacesClient {
  readonly getVenueCalls: string[] = [];
  readonly venues = new Map<string, Venue>();
  failure: Error | null = null;

  getVenue(venueId: string): Promise<Venue> {
    this.getVenueCalls.push(venueId);
    if (this.failure) return Promise.reject(this.failure);
    const venue = this.venues.get(venueId);
    return venue
      ? Promise.resolve(venue)
      : Promise.reject(new PlacesRefusedError('unprocessable', 'unknown-venue', 'unknown venue'));
  }
  searchVenues(): never {
    throw new Error('not used');
  }
  book(): never {
    throw new Error('not used');
  }
  cancelBooking(): never {
    throw new Error('not used');
  }
  findCurrentBooking(): never {
    throw new Error('not used');
  }
}

/** In-memory store with the reload-then-update shape of the real unit of work. */
class FakeUnitOfWork implements UnitOfWork {
  readonly stored = new Map<string, Event>();
  readonly updates: Event[] = [];
  updateError: Error | null = null;

  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    const tx = {
      events: {
        findById: (id: string) => Promise.resolve(this.stored.get(id) ?? null),
        update: (event: Event) => {
          if (this.updateError) return Promise.reject(this.updateError);
          this.updates.push(event);
          return Promise.resolve();
        },
      },
    } as unknown as TransactionContext;
    return work(tx);
  }
}

class SpyLogger implements ApplicationLogger {
  readonly warnings: { obj: object; msg: string }[] = [];
  warn(obj: object, msg: string): void {
    this.warnings.push({ obj, msg });
  }
  error(): void {
    // not used
  }
}

class SpyFallbacks implements FallbackRecorder {
  readonly recorded: { dependency: Dependency; fallback: string }[] = [];
  recordFallback(dependency: Dependency, fallback: string): void {
    this.recorded.push({ dependency, fallback });
  }
}

const venue = (placeId: string, name: string, city: string) =>
  Venue.of({ placeId, name, city, capacity: 500 });

describe('PlaceCopyRefresh', () => {
  let places: FakePlacesClient;
  let unitOfWork: FakeUnitOfWork;
  let fallbacks: SpyFallbacks;
  let logger: SpyLogger;
  let refresh: PlaceCopyRefresh;

  /** An event booked at `placeId` with the stored copy Coliseu / Porto, also stored in the unit of work. */
  function stored(placeId = 'venue-1'): Event {
    const event = anEvent({ placeId, placeName: 'Coliseu', city: 'Porto' });
    unitOfWork.stored.set(event.eventId, anEvent(event.toSnapshot()));
    return event;
  }

  beforeEach(() => {
    places = new FakePlacesClient();
    unitOfWork = new FakeUnitOfWork();
    fallbacks = new SpyFallbacks();
    logger = new SpyLogger();
    refresh = new PlaceCopyRefresh(places, unitOfWork, fallbacks, logger);
    places.venues.set('venue-1', venue('venue-1', 'Coliseu', 'Porto'));
  });

  it('no booking: no call to Places', async () => {
    const draft = aDraft();

    await expect(refresh.refresh(draft)).resolves.toBe(draft);

    expect(places.getVenueCalls).toEqual([]);
  });

  it('same name and city: no write', async () => {
    const event = stored();

    await expect(refresh.refresh(event)).resolves.toBe(event);

    expect(unitOfWork.updates).toEqual([]);
  });

  it('changed copy: saves and returns the refreshed event', async () => {
    places.venues.set('venue-1', venue('venue-1', 'Coliseu Novo', 'Matosinhos'));
    const event = stored();

    const result = await refresh.refresh(event);

    expect(result.booking?.placeName).toBe('Coliseu Novo');
    expect(result.booking?.city).toBe('Matosinhos');
    expect(unitOfWork.updates).toHaveLength(1);
    expect(fallbacks.recorded).toEqual([]);
  });

  it('Places unavailable: returns the stored copy and records a fallback', async () => {
    places.failure = new DependencyUnavailableError('places');
    const event = stored();

    const result = await refresh.refresh(event);

    expect(result.booking?.placeName).toBe('Coliseu');
    expect(fallbacks.recorded).toEqual([{ dependency: 'places', fallback: 'stored-place-copy' }]);
    expect(logger.warnings).toHaveLength(1);
    expect(logger.warnings[0]?.obj).toEqual({ eventId: event.eventId, dependency: 'places' });
    expect(unitOfWork.updates).toEqual([]);
  });

  it('unknown venue: returns the stored copy without counting a fallback', async () => {
    const event = stored('venue-gone');

    const result = await refresh.refresh(event);

    expect(result.booking?.placeName).toBe('Coliseu');
    expect(fallbacks.recorded).toEqual([]);
    expect(logger.warnings).toHaveLength(1);
  });

  it('version conflict on save: returns the loaded event', async () => {
    places.venues.set('venue-1', venue('venue-1', 'Coliseu Novo', 'Matosinhos'));
    unitOfWork.updateError = new ConcurrencyConflictError('Event', 'x');
    const event = stored();

    await expect(refresh.refresh(event)).resolves.toBe(event);
  });

  it('another save error propagates', async () => {
    places.venues.set('venue-1', venue('venue-1', 'Coliseu Novo', 'Matosinhos'));
    unitOfWork.updateError = new Error('db down');

    await expect(refresh.refresh(stored())).rejects.toThrow('db down');
  });

  it('the event vanished before the reload: returns the loaded event', async () => {
    places.venues.set('venue-1', venue('venue-1', 'Coliseu Novo', 'Matosinhos'));
    const event = stored();
    unitOfWork.stored.clear();

    await expect(refresh.refresh(event)).resolves.toBe(event);
  });

  it('refreshAll fetches each placeId once and keeps order', async () => {
    places.venues.set('venue-2', venue('venue-2', 'Altice Arena', 'Lisboa'));
    const a = stored('venue-1');
    const b = stored('venue-2');
    const c = stored('venue-1');

    const result = await refresh.refreshAll([a, b, c]);

    expect(places.getVenueCalls.sort()).toEqual(['venue-1', 'venue-2']);
    expect(result.map((e) => e.eventId)).toEqual([a.eventId, b.eventId, c.eventId]);
    expect(result[1]?.booking?.placeName).toBe('Altice Arena');
  });

  it('refreshAll with Places down returns every stored copy', async () => {
    places.failure = new DependencyUnavailableError('places');
    const events = [stored('venue-1'), stored('venue-2'), stored('venue-1')];

    const result = await refresh.refreshAll(events);

    expect(result.map((e) => e.booking?.placeName)).toEqual(['Coliseu', 'Coliseu', 'Coliseu']);
    expect(fallbacks.recorded).toHaveLength(3);
  });
});
