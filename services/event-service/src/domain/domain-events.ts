import type { EventCategoryValue } from './event-details.js';

/**
 * Domain events: facts the Event aggregate records when its state changes (spec §4.2).
 *
 * They are internal to the domain. The use case drains them with `event.pullDomainEvents()`,
 * maps each one to its integration event (the message schema in `@group2/contracts`, which adds
 * the header messageId / occurredAt / schemaVersion) and writes it to the outbox in the same
 * transaction as the event.
 */
export abstract class DomainEvent {
  abstract readonly type: string;

  protected constructor(readonly eventId: string) {}
}

export class EventPublished extends DomainEvent {
  readonly type = 'EventPublished';
  readonly promoterId: string;
  readonly title: string;
  readonly category: EventCategoryValue;
  readonly minAge: number | null;
  readonly maxTickets: number;
  readonly placeId: string;
  readonly reservationId: string;
  readonly startDateTime: Date;
  readonly endDateTime: Date;

  constructor(p: Omit<EventPublished, 'type'>) {
    super(p.eventId);
    this.promoterId = p.promoterId;
    this.title = p.title;
    this.category = p.category;
    this.minAge = p.minAge;
    this.maxTickets = p.maxTickets;
    this.placeId = p.placeId;
    this.reservationId = p.reservationId;
    this.startDateTime = p.startDateTime;
    this.endDateTime = p.endDateTime;
  }
}

export class EventPostponed extends DomainEvent {
  readonly type = 'EventPostponed';
  /** New if a Rebooking was made. */
  readonly reservationId: string;
  readonly previousStartDateTime: Date;
  readonly previousEndDateTime: Date;
  readonly newStartDateTime: Date;
  readonly newEndDateTime: Date;

  constructor(p: Omit<EventPostponed, 'type'>) {
    super(p.eventId);
    this.reservationId = p.reservationId;
    this.previousStartDateTime = p.previousStartDateTime;
    this.previousEndDateTime = p.previousEndDateTime;
    this.newStartDateTime = p.newStartDateTime;
    this.newEndDateTime = p.newEndDateTime;
  }
}

export class EventPlaceChanged extends DomainEvent {
  readonly type = 'EventPlaceChanged';
  readonly previousPlaceId: string | null;
  readonly newPlaceId: string;
  readonly newReservationId: string;
  readonly placeName: string;
  readonly city: string;
  readonly maxTickets: number;

  constructor(p: Omit<EventPlaceChanged, 'type'>) {
    super(p.eventId);
    this.previousPlaceId = p.previousPlaceId;
    this.newPlaceId = p.newPlaceId;
    this.newReservationId = p.newReservationId;
    this.placeName = p.placeName;
    this.city = p.city;
    this.maxTickets = p.maxTickets;
  }
}

/**
 * A PUBLISHED event changed its title or maxTickets without a change of place (agreed with
 * Group 3). Both values are always the current ones, not only the field that changed.
 */
export class EventUpdated extends DomainEvent {
  readonly type = 'EventUpdated';
  readonly title: string;
  readonly maxTickets: number;

  constructor(p: Omit<EventUpdated, 'type'>) {
    super(p.eventId);
    this.title = p.title;
    this.maxTickets = p.maxTickets;
  }
}

export class EventCancelled extends DomainEvent {
  readonly type = 'EventCancelled';
  readonly reason: string;
  readonly reservationId: string | null;

  constructor(p: Omit<EventCancelled, 'type'>) {
    super(p.eventId);
    this.reason = p.reason;
    this.reservationId = p.reservationId;
  }
}

export class EventCompleted extends DomainEvent {
  readonly type = 'EventCompleted';
  readonly placeId: string;
  readonly completedAt: Date;

  constructor(p: Omit<EventCompleted, 'type'>) {
    super(p.eventId);
    this.placeId = p.placeId;
    this.completedAt = p.completedAt;
  }
}

/** Closed union, so the use case can `switch (e.type)` exhaustively when mapping to messages. */
export type EventDomainEvent =
  | EventPublished
  | EventPostponed
  | EventPlaceChanged
  | EventUpdated
  | EventCancelled
  | EventCompleted;
