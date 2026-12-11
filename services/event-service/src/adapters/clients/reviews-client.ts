import { z } from 'zod';
import { DependencyUnavailableError } from '../../application/errors.js';
import type { EventRating, ReviewSummary, ReviewsClient } from '../../application/ports.js';
import type { HttpResponse, HttpTransport } from './http-client.js';

// Wire shapes of Reviews (Group 1), as in their OpenAPI: all in this file.
const ratingSchema = z.looseObject({
  average: z.number().nullable(),
  count: z.number().int().nonnegative(),
});
const reviewListSchema = z.array(
  z.looseObject({
    reviewId: z.string().min(1),
    rating: z.number(),
    content: z.string().nullable(),
    createdAt: z.string(),
  }),
);

/** Anti-corruption layer for Reviews (Group 1). */
export class HttpReviewsClient implements ReviewsClient {
  static readonly TIMEOUT_MS = 2_000;

  constructor(private readonly transport: HttpTransport) {}

  async getEventRating(eventId: string, includeReviews: boolean): Promise<EventRating> {
    const [rating, reviews] = await Promise.all([
      this.fetchRating(eventId),
      includeReviews ? this.fetchReviews(eventId) : undefined,
    ]);
    return { ...rating, ...(reviews ? { reviews } : {}) };
  }

  private async fetchRating(eventId: string): Promise<EventRating> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/api/v1/ratings/events/${encodeURIComponent(eventId)}`,
    });
    if (res.status === 404) return { averageRating: null, reviewCount: 0 };
    const { average, count } = this.parse(ratingSchema, res);
    return { averageRating: average, reviewCount: count };
  }

  private async fetchReviews(eventId: string): Promise<ReviewSummary[]> {
    const res = await this.transport.request({
      method: 'GET',
      path: '/api/v1/reviews',
      query: { eventId, target: 'EVENT' },
    });
    return this.parse(reviewListSchema, res).map((r) => ({
      reviewId: r.reviewId,
      rating: r.rating,
      comment: r.content,
      createdAt: r.createdAt,
    }));
  }

  private parse<T extends z.ZodType>(schema: T, res: HttpResponse): z.infer<T> {
    if (res.status !== 200) {
      throw new DependencyUnavailableError('reviews', new Error(`unexpected status ${res.status}`));
    }
    const parsed = schema.safeParse(res.body);
    if (!parsed.success) throw new DependencyUnavailableError('reviews', parsed.error);
    return parsed.data;
  }
}
