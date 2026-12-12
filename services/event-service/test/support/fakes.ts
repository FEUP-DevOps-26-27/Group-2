import { PlacesRefusedError } from '../../src/application/errors.js';
import type {
  ApplicationLogger,
  BookingOrder,
  CurrentBooking,
  EventRepository,
  EventSearchFilters,
  OutboxMessage,
  Page,
  PageResult,
  PlacesClient,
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
  search(filters: EventSearchFilters, page: Page): Promise<PageResult<Event>> {
    const all = [...this.rows.values()]
      .filter((r) => {
        if (r.status !== 'PUBLISHED') return false;
        if (filters.category && r.category !== filters.category) return false;
        if (filters.city && r.city?.toLowerCase() !== filters.city.toLowerCase()) return false;
        if (filters.from && r.startDateTime < filters.from) return false;
        if (filters.to && r.startDateTime > filters.to) return false;
        return true;
      })
      .sort((a, b) => a.startDateTime.getTime() - b.startDateTime.getTime());
    const start = (page.page - 1) * page.limit;
    return Promise.resolve({
      items: all.slice(start, start + page.limit).map((r) => Event.fromSnapshot(r)),
      total: all.length,
      page: page.page,
      limit: page.limit,
    });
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
