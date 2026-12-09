import { describe, expect, it } from 'vitest';
import { HttpReviewsClient } from '../../../src/adapters/clients/reviews-client.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { FakeTransport } from '../../support/fake-transport.js';

function setup() {
  const transport = new FakeTransport();
  return { transport, client: new HttpReviewsClient(transport) };
}

const ratingBody = {
  eventId: 'e1',
  average: 4.2,
  count: 5,
  distribution: { '1': 0, '2': 0, '3': 1, '4': 2, '5': 2 },
  stampedAt: '2027-03-04T10:00:00Z',
};

const review = {
  reviewId: 'r1',
  eventId: 'e1',
  target: 'EVENT',
  venueId: null,
  userId: 'u1',
  rating: 5,
  content: 'Great',
  createdAt: '2027-03-04T10:00:00Z',
  updatedAt: null,
};

describe('HttpReviewsClient', () => {
  it('getEventRating: summary only calls the rating endpoint', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: ratingBody });
    expect(await client.getEventRating('e/1', false)).toEqual({
      averageRating: 4.2,
      reviewCount: 5,
    });
    expect(transport.requests).toEqual([{ method: 'GET', path: '/api/v1/ratings/events/e%2F1' }]);
  });

  it('getEventRating: no reviews gives a null average', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { ...ratingBody, average: null, count: 0 } });
    expect(await client.getEventRating('e1', false)).toEqual({
      averageRating: null,
      reviewCount: 0,
    });
  });

  it('getEventRating: with reviews also lists the event reviews', async () => {
    const { transport, client } = setup();
    transport.respond(
      { status: 200, body: { ...ratingBody, average: 5, count: 2 } },
      { status: 200, body: [review, { ...review, reviewId: 'r2', content: null }] },
    );
    expect(await client.getEventRating('e1', true)).toEqual({
      averageRating: 5,
      reviewCount: 2,
      reviews: [
        { reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-03-04T10:00:00Z' },
        { reviewId: 'r2', rating: 5, comment: null, createdAt: '2027-03-04T10:00:00Z' },
      ],
    });
    expect(transport.requests).toContainEqual({
      method: 'GET',
      path: '/api/v1/reviews',
      query: { eventId: 'e1', target: 'EVENT' },
    });
  });

  it('404 on the rating -> no rating', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 404, body: null });
    expect(await client.getEventRating('e1', false)).toEqual({
      averageRating: null,
      reviewCount: 0,
    });
  });

  it('malformed rating -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { average: 'high', count: 1 } });
    await expect(client.getEventRating('e1', false)).rejects.toMatchObject({
      dependency: 'reviews',
    });
  });

  it('malformed or failing reviews list -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond(
      { status: 200, body: ratingBody },
      { status: 200, body: [{ reviewId: 'r1' }] },
    );
    await expect(client.getEventRating('e1', true)).rejects.toMatchObject({
      dependency: 'reviews',
    });
    transport.respond({ status: 200, body: ratingBody }, { status: 500, body: null });
    await expect(client.getEventRating('e1', true)).rejects.toBeInstanceOf(
      DependencyUnavailableError,
    );
  });

  it('unexpected status -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 400, body: null });
    await expect(client.getEventRating('e1', false)).rejects.toBeInstanceOf(
      DependencyUnavailableError,
    );
  });

  it('transport error is propagated unchanged', async () => {
    const { transport, client } = setup();
    const failure = new DependencyUnavailableError('reviews');
    transport.respond(failure);
    await expect(client.getEventRating('e1', false)).rejects.toBe(failure);
  });
});
