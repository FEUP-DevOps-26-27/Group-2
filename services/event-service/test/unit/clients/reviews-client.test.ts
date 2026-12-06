import { describe, expect, it } from 'vitest';
import { HttpReviewsClient } from '../../../src/adapters/clients/reviews-client.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { FakeTransport } from '../../support/fake-transport.js';

function setup() {
  const transport = new FakeTransport();
  return { transport, client: new HttpReviewsClient(transport) };
}

describe('HttpReviewsClient', () => {
  it('getEventRating: summary only', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { averageRating: 4.2, reviewCount: 5 } });
    expect(await client.getEventRating('e/1', false)).toEqual({
      averageRating: 4.2,
      reviewCount: 5,
    });
    expect(transport.requests[0]).toEqual({
      method: 'GET',
      path: '/events/e%2F1/rating',
      query: { includeReviews: false },
    });
  });

  it('getEventRating: with reviews', async () => {
    const { transport, client } = setup();
    transport.respond({
      status: 200,
      body: {
        averageRating: 5,
        reviewCount: 2,
        reviews: [
          { reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-03-04T10:00:00Z', x: 1 },
          { reviewId: 'r2', rating: 5, createdAt: '2027-03-05T10:00:00Z' },
        ],
      },
    });
    expect(await client.getEventRating('e1', true)).toEqual({
      averageRating: 5,
      reviewCount: 2,
      reviews: [
        { reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-03-04T10:00:00Z' },
        { reviewId: 'r2', rating: 5, comment: null, createdAt: '2027-03-05T10:00:00Z' },
      ],
    });
    expect(transport.requests[0]?.query).toEqual({ includeReviews: true });
  });

  it('404 -> no rating', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 404, body: null });
    expect(await client.getEventRating('e1', false)).toEqual({
      averageRating: null,
      reviewCount: 0,
    });
  });

  it('malformed body -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { averageRating: 'high', reviewCount: 1 } });
    await expect(client.getEventRating('e1', false)).rejects.toMatchObject({
      dependency: 'reviews',
    });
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
