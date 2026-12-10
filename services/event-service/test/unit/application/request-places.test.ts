import { beforeEach, describe, expect, it } from 'vitest';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { RequestPlaces } from '../../../src/application/queries/request-places.js';
import {
  EventNotFoundError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents } from '../../support/fakes.js';

const venue = (placeId: string, capacity: number, city = 'Porto') =>
  Venue.of({ placeId, name: `Venue ${placeId}`, city, capacity });

describe('RequestPlaces', () => {
  const draft = aDraft({
    maxTickets: 100,
    startDateTime: new Date('2027-01-10T20:00:00Z'),
    endDateTime: new Date('2027-01-11T01:00:00Z'),
  });
  let places: FakePlaces;
  let query: RequestPlaces;

  beforeEach(() => {
    places = new FakePlaces();
    query = new RequestPlaces(new InMemoryEvents(draft, anEvent()), places);
  });

  it('searches with the event days, maxTickets and city, and maps the offers', async () => {
    places.offers = [
      { venue: venue('v1', 150), rating: 4.5 },
      { venue: venue('v2', 100), rating: null },
    ];

    const result = await query.execute(draft.eventId, 'promoter-1', 'Porto');

    expect(places.searchCalls).toEqual([
      {
        days: { firstDay: '2027-01-10', lastDay: '2027-01-11' },
        minCapacity: 100,
        city: 'Porto',
      },
    ]);
    expect(result).toEqual([
      { placeId: 'v1', name: 'Venue v1', city: 'Porto', capacity: 150, rating: 4.5 },
      { placeId: 'v2', name: 'Venue v2', city: 'Porto', capacity: 100, rating: null },
    ]);
  });

  it('searches without a city when none is given', async () => {
    await query.execute(draft.eventId, 'promoter-1');
    expect(places.searchCalls[0]?.city).toBeUndefined();
  });

  it('drops venues below maxTickets even if Places returned them', async () => {
    places.offers = [
      { venue: venue('small', 99), rating: 5 },
      { venue: venue('ok', 100), rating: 3 },
    ];
    const result = await query.execute(draft.eventId, 'promoter-1');
    expect(result.map((p) => p.placeId)).toEqual(['ok']);
  });

  it('returns an empty list when nothing is eligible', async () => {
    await expect(query.execute(draft.eventId, 'promoter-1')).resolves.toEqual([]);
  });

  it('404 when the event does not exist', async () => {
    await expect(query.execute('missing', 'promoter-1')).rejects.toThrow(EventNotFoundError);
    expect(places.searchCalls).toHaveLength(0);
  });

  it('403 when the caller is not the owner, without calling Places', async () => {
    await expect(query.execute(draft.eventId, 'someone-else')).rejects.toThrow(NotEventOwnerError);
    expect(places.searchCalls).toHaveLength(0);
  });

  it('409 when the event is not a DRAFT, without calling Places', async () => {
    const published = anEvent();
    const q = new RequestPlaces(new InMemoryEvents(published), places);
    await expect(q.execute(published.eventId, 'promoter-1')).rejects.toThrow(
      InvalidEventStateError,
    );
    expect(places.searchCalls).toHaveLength(0);
  });

  it('propagates DependencyUnavailableError when Places is down', async () => {
    places.failure = new DependencyUnavailableError('places');
    await expect(query.execute(draft.eventId, 'promoter-1')).rejects.toThrow(
      DependencyUnavailableError,
    );
  });
});
