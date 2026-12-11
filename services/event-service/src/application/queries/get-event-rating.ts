import { EventNotFoundError } from '../../domain/errors.js';
import type { EventRating, EventRepository, ReviewsClient } from '../ports.js';

export type EventRatingResult = EventRating | Record<string, never>;

/**
 * getEventRating (spec §2.2): returns an event's rating (and optionally its reviews) from Reviews
 * (Group 1). Returns `{}` without calling Group 1 when the event is not COMPLETED.
 */
export class GetEventRating {
  constructor(
    private readonly events: EventRepository,
    private readonly reviews: ReviewsClient,
  ) {}

  async execute(
    eventId: string,
    userId: string | undefined,
    includeReviews = false,
  ): Promise<EventRatingResult> {
    const event = await this.events.findById(eventId);
    if (event === null || !event.isVisibleTo(userId)) {
      throw new EventNotFoundError(eventId);
    }
    if (event.status !== 'COMPLETED') return {};
    return this.reviews.getEventRating(eventId, includeReviews);
  }
}
