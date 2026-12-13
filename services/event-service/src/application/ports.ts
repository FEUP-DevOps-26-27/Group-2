import type { EventCategoryValue } from '../domain/event-details.js';
import type { EventStatus } from '../domain/event-lifecycle.js';
import type { BookingDays } from '../domain/event-schedule.js';
import type { Event } from '../domain/event.js';
import type { Venue } from '../domain/place.js';
import type { Dependency } from './errors.js';

// Interfaces the application needs from the outside world. Implementations live in `adapters/`.
// Commands and queries take these in their constructor, so unit tests can pass in-memory fakes.

/** 1-based page number and page size. */
export interface Page {
  page: number;
  limit: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

/** findEvents (spec §4.1): only PUBLISHED events; `from`/`to` bound startDateTime; ordered by startDateTime. */
export interface EventSearchFilters {
  category?: EventCategoryValue;
  city?: string;
  from?: Date;
  to?: Date;
}

export interface EventRepository {
  findById(eventId: string): Promise<Event | null>;
  /** Inserts a new event (version 0). */
  add(event: Event): Promise<void>;
  /**
   * Saves only if the stored version equals `event.version`, then stores version + 1.
   * Otherwise throws `ConcurrencyConflictError`. Every write to an existing event goes through here.
   */
  update(event: Event): Promise<void>;
  /**
   * Removes the event only if the stored version equals `event.version`.
   * Otherwise throws `ConcurrencyConflictError`.
   */
  delete(event: Event): Promise<void>;
  search(filters: EventSearchFilters, page: Page): Promise<PageResult<Event>>;
  /** listMyEvents: the promoter's events, optionally of one status. */
  listByPromoter(
    promoterId: string,
    status: EventStatus | undefined,
    page: Page,
  ): Promise<PageResult<Event>>;
  /** BookingCancelled is matched by booking id (spec §4.2). */
  findByReservationId(reservationId: string): Promise<Event | null>;
  /** Event Ends job: PUBLISHED events whose endDateTime <= now. */
  findEndedPublished(now: Date, limit: number): Promise<Event[]>;
  /** getReviewEligibility: at least one COMPLETED event of this promoter at this place. */
  hasCompletedEventAt(promoterId: string, placeId: string): Promise<boolean>;
}

/** A message waiting in the outbox. `payload` is the full message (header + payload) as JSON. */
export interface OutboxMessage {
  messageId: string;
  type: string;
  routingKey: string;
  payload: unknown;
  occurredAt: Date;
}

export interface Outbox {
  add(messages: OutboxMessage[]): Promise<void>;
}

/** Idempotent consumer: remembers the ids of messages already handled. */
export interface ProcessedMessages {
  /** Records `messageId`; returns false if it was already recorded (duplicate delivery). */
  markProcessed(messageId: string): Promise<boolean>;
}

/** Ports bound to one database transaction. */
export interface TransactionContext {
  events: EventRepository;
  outbox: Outbox;
  processedMessages: ProcessedMessages;
}

/**
 * Runs `work` in one local transaction: the event change and its outbox messages commit or roll
 * back together (transactional outbox). If `work` throws, nothing is saved and the error is rethrown.
 */
export interface UnitOfWork {
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>;
}

/** What the application needs from a logger; a pino `Logger` satisfies it structurally. */
export interface ApplicationLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Counts each time a dependency failure was answered with a fallback instead of an error. */
export interface FallbackRecorder {
  recordFallback(dependency: Dependency, fallback: string): void;
}

/** Throws `DependencyUnavailableError` when the Promoter service cannot be reached. */
export interface PromoterClient {
  isPromoter(userId: string): Promise<boolean>;
}

export interface VenueSearch {
  days: BookingDays;
  minCapacity: number;
  city?: string | undefined;
}

export interface VenueOffer {
  venue: Venue;
  /** Average rating of the venue; null when it has none. */
  rating: number | null;
}

export interface BookingOrder {
  eventId: string;
  /** User id of the promoter who owns the event. */
  promoterId: string;
  venueId: string;
  days: BookingDays;
  /** Set for a Rebooking: the booking this one replaces. */
  replacesBookingId?: string | undefined;
}

export interface CurrentBooking {
  bookingId: string;
  venueId: string;
}

/**
 * Places (Group 5). Every method throws `DependencyUnavailableError` when Places cannot be reached
 * and `PlacesRefusedError` when it refuses for a business reason.
 */
export interface PlacesClient {
  /** An unknown venue is a `PlacesRefusedError('unprocessable', 'unknown-venue')`. */
  getVenue(venueId: string): Promise<Venue>;
  searchVenues(search: VenueSearch): Promise<VenueOffer[]>;
  /** Returns the new booking id. */
  book(order: BookingOrder): Promise<string>;
  /** An unknown or ended booking counts as success: there is nothing left to release. */
  cancelBooking(bookingId: string): Promise<void>;
  findCurrentBooking(eventId: string): Promise<CurrentBooking | null>;
}

/** Throws `DependencyUnavailableError` when Tickets cannot be reached. */
export interface TicketsClient {
  /** Tickets sold and not returned, plus held by active reservations: the floor for maxTickets. */
  ticketsTaken(eventId: string): Promise<number>;
}

export interface ReviewSummary {
  reviewId: string;
  rating: number;
  comment: string | null;
  createdAt: string;
}

export interface EventRating {
  averageRating: number | null;
  reviewCount: number;
  reviews?: ReviewSummary[] | undefined;
}

/** Throws `DependencyUnavailableError` when Reviews cannot be reached. */
export interface ReviewsClient {
  getEventRating(eventId: string, includeReviews: boolean): Promise<EventRating>;
}
