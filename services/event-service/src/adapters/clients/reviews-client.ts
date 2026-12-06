import { z } from 'zod';
import { DependencyUnavailableError } from '../../application/errors.js';
import type { EventRating, ReviewsClient } from '../../application/ports.js';
import type { HttpTransport } from './http-client.js';

// Wire shape of Reviews (Group 1): best guess, all in this file.
const ratingSchema = z.looseObject({
  averageRating: z.number().nullable(),
  reviewCount: z.number().int().nonnegative(),
  reviews: z
    .array(
      z.looseObject({
        reviewId: z.string().min(1),
        rating: z.number(),
        comment: z.string().nullish(),
        createdAt: z.string(),
      }),
    )
    .optional(),
});

/** Anti-corruption layer for Reviews (Group 1). */
export class HttpReviewsClient implements ReviewsClient {
  static readonly TIMEOUT_MS = 2_000;

  constructor(private readonly transport: HttpTransport) {}

  async getEventRating(eventId: string, includeReviews: boolean): Promise<EventRating> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/events/${encodeURIComponent(eventId)}/rating`,
      query: { includeReviews },
    });
    if (res.status === 404) return { averageRating: null, reviewCount: 0 };
    if (res.status !== 200) {
      throw new DependencyUnavailableError('reviews', new Error(`unexpected status ${res.status}`));
    }
    const parsed = ratingSchema.safeParse(res.body);
    if (!parsed.success) throw new DependencyUnavailableError('reviews', parsed.error);
    const { averageRating, reviewCount, reviews } = parsed.data;
    return {
      averageRating,
      reviewCount,
      ...(reviews
        ? {
            reviews: reviews.map((r) => ({
              reviewId: r.reviewId,
              rating: r.rating,
              comment: r.comment ?? null,
              createdAt: r.createdAt,
            })),
          }
        : {}),
    };
  }
}
