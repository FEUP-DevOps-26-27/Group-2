import { beforeEach, describe, expect, it } from 'vitest';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import { GetEventDetails } from '../../../src/application/queries/get-event-details.js';
import { EventNotFoundError } from '../../../src/domain/errors.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

describe('GetEventDetails', () => {
  const draft = aDraft({ promoterId: 'promoter-1' });
  const published = anEvent({
    promoterId: 'promoter-1',
    placeId: 'v1',
    placeName: 'Old Name',
    city: 'Old City',
  });
  let places: FakePlaces;
  let store: InMemoryEvents;
  let query: GetEventDetails;

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set(
      'v1',
      Venue.of({ placeId: 'v1', name: 'New Name', city: 'Porto', capacity: 500 }),
    );
    store = new InMemoryEvents(draft, published);
    const refresh = new PlaceCopyRefresh(
      places,
      store.unitOfWork(),
      { recordFallback: () => {} },
      new SilentLogger(),
    );
    query = new GetEventDetails(store, refresh);
  });

  it('public read of a PUBLISHED event returns the stored copy without calling Places', async () => {
    const res = await query.execute(published.eventId, undefined);
    expect(res).toMatchObject({
      eventId: published.eventId,
      title: published.details.title,
      placeName: 'Old Name',
      city: 'Old City',
      status: 'PUBLISHED',
    });
    expect(places.getVenueCalls).toHaveLength(0);
  });

  it('owner read refreshes placeName and city from Places', async () => {
    const res = await query.execute(published.eventId, 'promoter-1');
    expect(res.placeName).toBe('New Name');
    expect(res.city).toBe('Porto');
    expect(places.getVenueCalls).toEqual(['v1']);
  });

  it('owner read falls back to the stored copy when Places is down', async () => {
    places.failure = new DependencyUnavailableError('places');
    const res = await query.execute(published.eventId, 'promoter-1');
    expect(res.placeName).toBe('Old Name');
    expect(res.city).toBe('Old City');
  });

  it('DRAFT is visible to its owner and 404 to everyone else', async () => {
    const own = await query.execute(draft.eventId, 'promoter-1');
    expect(own.eventId).toBe(draft.eventId);
    await expect(query.execute(draft.eventId, undefined)).rejects.toThrow(EventNotFoundError);
    await expect(query.execute(draft.eventId, 'other')).rejects.toThrow(EventNotFoundError);
  });

  it('404 for an unknown event', async () => {
    await expect(query.execute('missing', 'promoter-1')).rejects.toThrow(EventNotFoundError);
  });
});
