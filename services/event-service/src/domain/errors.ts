/**
 * Domain errors. `kind` tells `adapters/http` which status to use (design doc section 7):
 * validation → 400, forbidden → 403, not_found → 404, conflict → 409.
 * `code` is stable and machine-readable (it can become the problem+json `type`).
 */
export type DomainErrorKind = 'validation' | 'forbidden' | 'not_found' | 'conflict';

export class DomainError extends Error {
  readonly kind: DomainErrorKind;
  readonly code: string;

  constructor(kind: DomainErrorKind, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
    this.code = code;
  }
}

/** A field of the event is invalid (title, category, maxTickets, minAge, dates, reason). */
export class InvalidEventDataError extends DomainError {
  constructor(code: string, message: string) {
    super('validation', code, message);
  }
}

export class EventNotFoundError extends DomainError {
  constructor(eventId: string) {
    super('not_found', 'event-not-found', `Event ${eventId} does not exist`);
  }
}

/** The caller is not the event's promoter (spec §2: event.promoterId == the user id). */
export class NotEventOwnerError extends DomainError {
  constructor() {
    super('forbidden', 'not-event-owner', 'Only the promoter who owns the event can do this');
  }
}

/** createEvent: the Promoter service does not know the caller as a promoter (spec §2.3). */
export class NotAPromoterError extends DomainError {
  constructor() {
    super('forbidden', 'not-a-promoter', 'Only a registered promoter can create events');
  }
}

/** The operation is not allowed in the event's current state (spec §1.2, Figure 1). */
export class InvalidEventStateError extends DomainError {
  readonly operation: string;
  readonly status: string;

  constructor(operation: string, status: string) {
    super('conflict', 'invalid-event-state', `Cannot ${operation} an event in state ${status}`);
    this.operation = operation;
    this.status = status;
  }
}

/** maxTickets > capacity of the place (spec §1.1 note on maxTickets). */
export class CapacityExceededError extends DomainError {
  constructor(maxTickets: number, capacity: number) {
    super(
      'conflict',
      'capacity-exceeded',
      `maxTickets (${maxTickets}) exceeds the capacity of the place (${capacity})`,
    );
  }
}

/** A PUBLISHED event cannot go below the tickets already sold (spec §2.3 updateEvent). */
export class TicketsAlreadySoldError extends DomainError {
  constructor(maxTickets: number, ticketsSold: number) {
    super(
      'conflict',
      'tickets-already-sold',
      `maxTickets (${maxTickets}) is lower than the tickets already sold (${ticketsSold})`,
    );
  }
}

/** publishEvent needs a booked place (spec §2.3). */
export class NoPlaceBookedError extends DomainError {
  constructor() {
    super('conflict', 'no-place-booked', 'The event has no place booked');
  }
}

/** publishEvent needs a start date in the future (spec §2.3). */
export class EventAlreadyStartedError extends DomainError {
  constructor() {
    super('conflict', 'event-already-started', 'The event start date is not in the future');
  }
}
