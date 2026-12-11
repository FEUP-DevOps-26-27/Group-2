import { PlacesRefusedError } from '../../src/application/errors.js';
import type {
  ApplicationLogger,
  BookingOrder,
  CurrentBooking,
  EventRating,
  EventRepository,
  OutboxMessage,
  PlacesClient,
  ReviewsClient,
  TransactionContext,
  UnitOfWork,
  VenueOffer,
  VenueSearch,
} from '../../src/application/ports.js';
import { Event } from '../../src/domain/event.js';
import type { Venue } from '../../src/domain/place.js';

/** In-memory Places: venues by id, programmable results, every call recorded. */
export class FakePlaces implements PlacesClient {
  readonly venues = new Map<string, Venue>();
  readonly getVenueCalls: string[] = [];
  readonly searchCalls: VenueSearch[] = [];
  readonly bookCalls: BookingOrder[] = [];
  readonly cancelCalls: string[] = [];
  offers: VenueOffer[] = [];
  failure: Error | null = null;
  bookFailure: Error | null = null;
  nextBookingId = 'booking-new';

  getVenue(venueId: string): Promise<Venue> {
    this.getVenueCalls.push(venueId);
    if (this.failure) return Promise.reject(this.failure);
    const venue = this.venues.get(venueId);
    return venue
      ? Promise.resolve(venue)
      : Promise.reject(new PlacesRefusedError('unprocessable', 'unknown-venue', 'unknown venue'));
  }
  searchVenues(search: VenueSearch): Promise<VenueOffer[]> {
    this.searchCalls.push(search);
    return this.failure ? Promise.reject(this.failure) : Promise.resolve(this.offers);
  }
  book(order: BookingOrder): Promise<string> {
    this.bookCalls.push(order);
    return this.bookFailure
      ? Promise.reject(this.bookFailure)
      : Promise.resolve(this.nextBookingId);
  }
  cancelBooking(bookingId: string): Promise<void> {
    this.cancelCalls.push(bookingId);
    return Promise.resolve();
  }
  findCurrentBooking(): Promise<CurrentBooking | null> {
    return Promise.resolve(null);
  }
}

/** In-memory events and outbox; `findById` returns a fresh copy each time, like a database. */
export class InMemoryEvents implements EventRepository {
  private readonly rows = new Map<string, ReturnType<Event['toSnapshot']>>();
  readonly outbox: OutboxMessage[] = [];
  updateCount = 0;
  /** When set, `update` throws it (a failed save). */
  updateFailure: Error | null = null;

  constructor(...events: Event[]) {
    for (const e of events) this.rows.set(e.eventId, e.toSnapshot());
  }

  findById(eventId: string): Promise<Event | null> {
    const row = this.rows.get(eventId);
    return Promise.resolve(row ? Event.fromSnapshot(row) : null);
  }
  update(event: Event): Promise<void> {
    if (this.updateFailure) return Promise.reject(this.updateFailure);
    this.updateCount++;
    this.rows.set(event.eventId, { ...event.toSnapshot(), version: event.version + 1 });
    return Promise.resolve();
  }
  add(): Promise<void> {
    throw new Error('not used');
  }
  search(): never {
    throw new Error('not used');
  }
  listByPromoter(): never {
    throw new Error('not used');
  }
  findByReservationId(): never {
    throw new Error('not used');
  }
  findEndedPublished(): never {
    throw new Error('not used');
  }
  hasCompletedEventAt(): never {
    throw new Error('not used');
  }

  get(eventId: string): Event {
    return Event.fromSnapshot(this.rows.get(eventId)!);
  }

  unitOfWork(): UnitOfWork {
    const tx: TransactionContext = {
      events: this,
      outbox: {
        add: (messages) => {
          this.outbox.push(...messages);
          return Promise.resolve();
        },
      },
      processedMessages: { markProcessed: () => Promise.resolve(true) },
    };
    return { run: (work) => work(tx) };
  }
}

export class SilentLogger implements ApplicationLogger {
  warn(): void {}
  error(): void {}
}

/** In-memory Reviews (Group 1): programmable rating response and call recording. */
export class FakeReviews implements ReviewsClient {
  readonly calls: Array<{ eventId: string; includeReviews: boolean }> = [];
  rating: EventRating = {
    averageRating: 4.5,
    reviewCount: 2,
    reviews: [{ reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-01-12T10:00:00Z' }],
  };
  failure: Error | null = null;

  getEventRating(eventId: string, includeReviews: boolean): Promise<EventRating> {
    this.calls.push({ eventId, includeReviews });
    if (this.failure) return Promise.reject(this.failure);
    const { reviews, ...summary } = this.rating;
    return Promise.resolve(includeReviews ? { ...summary, reviews } : summary);
  }
}
