import { InvalidEventDataError, InvalidEventStateError } from './errors.js';

// The event life cycle (spec §1.2) and the reason that comes with a cancellation.

export const EVENT_STATUSES = ['DRAFT', 'PUBLISHED', 'COMPLETED', 'CANCELLED'] as const;

export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Operations of spec §2.3 whose availability depends on the event's status. */
export type EventOperation =
  | 'update'
  | 'delete'
  | 'requestPlaces'
  | 'bookPlace'
  | 'publish'
  | 'postpone'
  | 'cancel'
  | 'complete';

/**
 * Event life cycle (spec §1.2, Figure 1) as a transition table:
 *
 *   DRAFT ──publish──▶ PUBLISHED ──cancel / BookingCancelled──▶ CANCELLED
 *     │                    │
 *   delete                 └──Event Ends job──▶ COMPLETED
 *     ▼
 *   (removed)
 *
 * COMPLETED and CANCELLED are final. Postponing and changing the place keep the event
 * PUBLISHED. A DRAFT is deleted, never cancelled. This class only answers questions; the
 * commands in `application/` change the status.
 */
export class EventLifecycle {
  /** In which statuses each operation is allowed. */
  private static readonly ALLOWED: Readonly<Record<EventOperation, readonly EventStatus[]>> = {
    update: ['DRAFT', 'PUBLISHED'],
    delete: ['DRAFT'],
    requestPlaces: ['DRAFT'],
    bookPlace: ['DRAFT'],
    publish: ['DRAFT'],
    postpone: ['PUBLISHED'],
    cancel: ['PUBLISHED'],
    complete: ['PUBLISHED'],
  };

  /** The status an operation leads to, when it changes the status at all. */
  private static readonly NEXT: Readonly<Partial<Record<EventOperation, EventStatus>>> = {
    publish: 'PUBLISHED',
    cancel: 'CANCELLED',
    complete: 'COMPLETED',
  };

  private constructor() {}

  static allows(operation: EventOperation, status: EventStatus): boolean {
    return EventLifecycle.ALLOWED[operation].includes(status);
  }

  /** Refuses the operation with 409 when the status does not allow it. */
  static assertAllows(operation: EventOperation, status: EventStatus): void {
    if (!EventLifecycle.allows(operation, status)) {
      throw new InvalidEventStateError(operation, status);
    }
  }

  /** The status after `operation` (checked first). Unchanged for operations that keep it. */
  static next(operation: EventOperation, status: EventStatus): EventStatus {
    EventLifecycle.assertAllows(operation, status);
    return EventLifecycle.NEXT[operation] ?? status;
  }

  /** Visible to everyone, not only the owner. A DRAFT never is (spec §2.2). */
  static isPublic(status: EventStatus): boolean {
    return status !== 'DRAFT';
  }

  /** Tickets are on sale: edits must respect sold tickets and a new place is announced. */
  static isOnSale(status: EventStatus): boolean {
    return status === 'PUBLISHED';
  }

  static isFinal(status: EventStatus): boolean {
    return status === 'COMPLETED' || status === 'CANCELLED';
  }
}

/** Value object: why a PUBLISHED event was cancelled (cancelEvent's `reason`, spec §2.3). */
export class CancellationReason {
  static readonly MAX_LENGTH = 500;

  /** Used when the Venue Manager cancels the booking (BookingCancelled, spec §4.2). */
  static readonly VENUE_CANCELLED = new CancellationReason('VENUE_CANCELLED');

  private constructor(readonly value: string) {}

  static of(text: string): CancellationReason {
    const value = text.trim();
    if (value.length === 0 || value.length > CancellationReason.MAX_LENGTH) {
      throw new InvalidEventDataError(
        'invalid-reason',
        `reason must have between 1 and ${CancellationReason.MAX_LENGTH} characters`,
      );
    }
    return new CancellationReason(value);
  }

  toString(): string {
    return this.value;
  }
}
