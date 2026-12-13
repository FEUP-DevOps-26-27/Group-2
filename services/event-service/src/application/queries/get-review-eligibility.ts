import type { EventRepository } from '../ports.js';

/**
 * getReviewEligibility (spec §4.1): may this user review this place as its promoter? Called by
 * Reviews (Group 1) before it accepts a promoter's review of a place.
 *
 * Eligible when the user (Group 4's user id, which is also the promoterId) has at least one
 * COMPLETED event at the venue (Group 5's venue id, stored as the event's placeId). Computed from
 * our own events, no other service is called. A user who is not a promoter, or has no events, is
 * simply not eligible (never 404).
 */
export class GetReviewEligibility {
  constructor(private readonly events: EventRepository) {}

  async execute(venueId: string, userId: string): Promise<{ eligible: boolean }> {
    return { eligible: await this.events.hasCompletedEventAt(userId, venueId) };
  }
}
