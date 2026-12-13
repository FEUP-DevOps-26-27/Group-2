import { beforeEach, describe, expect, it } from 'vitest';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import { ListMyEvents } from '../../../src/application/queries/list-my-events.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

describe('ListMyEvents', () => {
  const mineDraft = aDraft({ promoterId: 'promoter-1' });
  const minePublished = anEvent({
    promoterId: 'promoter-1',
    placeId: 'v1',
    placeName: 'Old Name',
    city: 'Old City',
  });
  const someoneElses = anEvent({ promoterId: 'promoter-2' });
  let places: FakePlaces;
  let store: InMemoryEvents;
  let query: ListMyEvents;

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set(
      'v1',
      Venue.of({ placeId: 'v1', name: 'New Name', city: 'Porto', capacity: 500 }),
    );
    store = new InMemoryEvents(mineDraft, minePublished, someoneElses);
    const refresh = new PlaceCopyRefresh(
      places,
      store.unitOfWork(),
      { recordFallback: () => {} },
      new SilentLogger(),
    );
    query = new ListMyEvents(store, refresh);
  });

  it('returns only the promoter’s events and refreshes place copies', async () => {
    const res = await query.execute('promoter-1', undefined, { page: 1, limit: 20 });
    expect(res.total).toBe(2);
    expect(res.items.map((e) => e.eventId).sort()).toEqual(
      [mineDraft.eventId, minePublished.eventId].sort(),
    );
    const pub = res.items.find((e) => e.eventId === minePublished.eventId);
    expect(pub?.placeName).toBe('New Name');
    expect(pub?.city).toBe('Porto');
  });

  it('filters by status when given', async () => {
    const res = await query.execute('promoter-1', 'DRAFT', { page: 1, limit: 20 });
    expect(res.total).toBe(1);
    expect(res.items[0]?.eventId).toBe(mineDraft.eventId);
  });

  it('falls back to the stored copy when Places is down', async () => {
    places.failure = new DependencyUnavailableError('places');
    const res = await query.execute('promoter-1', 'PUBLISHED', { page: 1, limit: 20 });
    expect(res.items[0]?.placeName).toBe('Old Name');
  });
});
