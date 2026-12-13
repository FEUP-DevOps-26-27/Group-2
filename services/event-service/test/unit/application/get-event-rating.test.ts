import { beforeEach, describe, expect, it } from 'vitest';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { GetEventRating } from '../../../src/application/queries/get-event-rating.js';
import { EventNotFoundError } from '../../../src/domain/errors.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakeReviews, InMemoryEvents } from '../../support/fakes.js';

describe('GetEventRating', () => {
  const completed = anEvent({ status: 'COMPLETED' });
  const published = anEvent({ status: 'PUBLISHED' });
  const cancelled = anEvent({ status: 'CANCELLED' });
  const draft = aDraft({ promoterId: 'promoter-1' });
  let reviews: FakeReviews;
  let store: InMemoryEvents;
  let query: GetEventRating;

  beforeEach(() => {
    reviews = new FakeReviews();
    store = new InMemoryEvents(completed, published, cancelled, draft);
    query = new GetEventRating(store, reviews);
  });

  it('returns the rating summary for a COMPLETED event without reviews by default', async () => {
    const result = await query.execute(completed.eventId, 'any-user');
    expect(result).toEqual({ averageRating: 4.5, reviewCount: 2 });
    expect(reviews.calls).toEqual([{ eventId: completed.eventId, includeReviews: false }]);
  });

  it('includes reviews when includeReviews is true', async () => {
    const result = await query.execute(completed.eventId, 'any-user', true);
    expect(result).toEqual({
      averageRating: 4.5,
      reviewCount: 2,
      reviews: [{ reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-01-12T10:00:00Z' }],
    });
    expect(reviews.calls).toEqual([{ eventId: completed.eventId, includeReviews: true }]);
  });

  it.each([
    ['PUBLISHED', published.eventId, 'any-user'],
    ['CANCELLED', cancelled.eventId, 'any-user'],
    ['DRAFT (owner)', draft.eventId, 'promoter-1'],
  ])('returns {} without calling Reviews when the event is %s', async (_label, id, userId) => {
    expect(await query.execute(id, userId, true)).toEqual({});
    expect(reviews.calls).toHaveLength(0);
  });

  it('404 for an unknown event or a DRAFT requested by another user', async () => {
    await expect(query.execute('missing', 'any-user')).rejects.toThrow(EventNotFoundError);
    await expect(query.execute(draft.eventId, 'other-user')).rejects.toThrow(EventNotFoundError);
    expect(reviews.calls).toHaveLength(0);
  });

  it('503 propagates when Reviews is unavailable', async () => {
    reviews.failure = new DependencyUnavailableError('reviews');
    await expect(query.execute(completed.eventId, 'any-user')).rejects.toThrow(
      DependencyUnavailableError,
    );
  });
});
