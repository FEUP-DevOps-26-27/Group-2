import { EventNotFoundError } from '../../domain/errors.js';
import type { EventRepository, PlacesClient } from '../ports.js';

export interface PlaceOption {
  placeId: string;
  name: string;
  city: string;
  capacity: number;
  /** As Group 5 reports it; null when the venue has no rating. */
  rating: number | null;
}

/**
 * requestPlaces (spec §2.3): the places the owner can book for a DRAFT. Asks Places (Group 5) for
 * venues free on the event's Lisbon days with capacity >= maxTickets (optionally in one city).
 * Nothing is stored, and Reviews (Group 1) is not called: the rating is the one Places returns.
 *
 * A venue below maxTickets is dropped even if Places returned it (defensive filter).
 * Places unavailable: `DependencyUnavailableError` (503).
 */
export class RequestPlaces {
  constructor(
    private readonly events: EventRepository,
    private readonly places: PlacesClient,
  ) {}

  async execute(eventId: string, userId: string, city?: string): Promise<PlaceOption[]> {
    const event = await this.events.findById(eventId);
    if (event === null) throw new EventNotFoundError(eventId);
    event.assertOwnedBy(userId);
    event.assertCanRequestPlaces();

    const offers = await this.places.searchVenues({
      days: event.schedule.bookingDays(),
      minCapacity: event.minVenueCapacity,
      city,
    });
    return offers
      .filter(({ venue }) => event.canBeHeldAt(venue))
      .map(({ venue, rating }) => ({
        placeId: venue.placeId,
        name: venue.name,
        city: venue.city,
        capacity: venue.capacity,
        rating,
      }));
  }
}
