import type { TicketLimit } from './event-details.js';

// Where an event happens: Group 5 (Places) venues, bookings and booking cancellations.

/**
 * Value object: a Group 5 venue as read with GET /venues/{venueId} (name, city, capacity).
 * Capacity belongs to Group 5 and is never stored here; it is read when a rule needs it.
 */
export class Venue {
  private constructor(
    readonly placeId: string,
    readonly name: string,
    readonly city: string,
    readonly capacity: number,
  ) {}

  static of(props: { placeId: string; name: string; city: string; capacity: number }): Venue {
    if (!Number.isInteger(props.capacity) || props.capacity < 0) {
      throw new Error(`Venue ${props.placeId}: capacity must be a non-negative integer`);
    }
    return new Venue(props.placeId, props.name, props.city, props.capacity);
  }

  /** capacity ≥ maxTickets. */
  canHold(limit: TicketLimit): boolean {
    return limit.value <= this.capacity;
  }

  /** The venue can hold the event's ticket limit (capacity ≥ maxTickets), otherwise 409. */
  assertCanHold(limit: TicketLimit): void {
    limit.assertFitsIn(this.capacity);
  }
}

/**
 * Value object: the place data an event keeps once a place is booked (spec §1.3).
 * The four values are always set together:
 * - placeId: Group 5's venueId;
 * - reservationId: Group 5's bookingId (a Rebooking gives a new one);
 * - placeName, city: a copy of Group 5 data for the public catalogue, refreshed on booking,
 *   on publication and on owner reads.
 */
export class PlaceBooking {
  private constructor(
    readonly placeId: string,
    readonly reservationId: string,
    readonly placeName: string,
    readonly city: string,
  ) {}

  static of(props: {
    placeId: string;
    reservationId: string;
    placeName: string;
    city: string;
  }): PlaceBooking {
    return new PlaceBooking(props.placeId, props.reservationId, props.placeName, props.city);
  }

  /** The booking Group 5 accepted for `venue`. */
  static forVenue(venue: Venue, reservationId: string): PlaceBooking {
    return new PlaceBooking(venue.placeId, reservationId, venue.name, venue.city);
  }

  isAt(placeId: string): boolean {
    return this.placeId === placeId;
  }

  hasReservation(reservationId: string): boolean {
    return this.reservationId === reservationId;
  }

  /** Same place, new Group 5 booking (after a Rebooking). */
  withReservation(reservationId: string): PlaceBooking {
    return new PlaceBooking(this.placeId, reservationId, this.placeName, this.city);
  }

  /** The stored copy already equals the venue's (same place, name and city). */
  hasPlaceCopyOf(venue: Pick<Venue, 'placeId' | 'name' | 'city'>): boolean {
    return this.isAt(venue.placeId) && this.placeName === venue.name && this.city === venue.city;
  }

  /** Same booking, fresh copy of the venue's name and city. */
  withPlaceCopyFrom(venue: Pick<Venue, 'name' | 'city'>): PlaceBooking {
    return new PlaceBooking(this.placeId, this.reservationId, venue.name, venue.city);
  }

  equals(other: PlaceBooking): boolean {
    return (
      this.placeId === other.placeId &&
      this.reservationId === other.reservationId &&
      this.placeName === other.placeName &&
      this.city === other.city
    );
  }
}

/** Value object: the relevant part of a consumed BookingCancelled message (spec §4.2). */
export class BookingCancellation {
  /** `cancelledBy` value when this service caused the cancellation itself. */
  static readonly THIS_SERVICE = 'events';

  private constructor(
    readonly bookingId: string,
    readonly cancelledBy: string,
  ) {}

  static of(props: { bookingId: string; cancelledBy: string }): BookingCancellation {
    return new BookingCancellation(props.bookingId, props.cancelledBy);
  }

  /** deleteEvent, a Rebooking or cancelEvent: we already know, so the message is ignored. */
  wasCausedByThisService(): boolean {
    return this.cancelledBy === BookingCancellation.THIS_SERVICE;
  }

  /** Matched by bookingId, not eventId: an old or duplicate booking id does not concern us. */
  concerns(booking: PlaceBooking | null): boolean {
    return booking !== null && booking.hasReservation(this.bookingId);
  }
}
