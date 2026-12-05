import type { EventCategoryValue } from '../domain/event-details.js';
import type { EventStatus } from '../domain/event-lifecycle.js';
import type { Event } from '../domain/event.js';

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
