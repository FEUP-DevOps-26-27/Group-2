import { CapacityExceededError, InvalidEventDataError, TicketsAlreadySoldError } from './errors.js';
import type { PlaceBooking } from './place.js';

// What an event is: its editable data (spec §1.3, FR2) and an edit of that data (updateEvent).

export type EventCategoryValue = 'MUSIC' | 'THEATER' | 'SPORTS' | 'CONFERENCE' | 'OTHER';

/** Value object (closed set): category is one of MUSIC, THEATER, SPORTS, CONFERENCE, OTHER (spec §1.3). */
export class EventCategory {
  static readonly MUSIC = new EventCategory('MUSIC');
  static readonly THEATER = new EventCategory('THEATER');
  static readonly SPORTS = new EventCategory('SPORTS');
  static readonly CONFERENCE = new EventCategory('CONFERENCE');
  static readonly OTHER = new EventCategory('OTHER');

  private static readonly ALL: readonly EventCategory[] = [
    EventCategory.MUSIC,
    EventCategory.THEATER,
    EventCategory.SPORTS,
    EventCategory.CONFERENCE,
    EventCategory.OTHER,
  ];

  private constructor(readonly value: EventCategoryValue) {}

  static values(): readonly EventCategory[] {
    return EventCategory.ALL;
  }

  static parse(raw: string): EventCategory {
    const category = EventCategory.ALL.find((c) => c.value === raw);
    if (!category) {
      const allowed = EventCategory.ALL.map((c) => c.value).join(', ');
      throw new InvalidEventDataError('invalid-category', `category must be one of ${allowed}`);
    }
    return category;
  }

  equals(other: EventCategory): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}

/**
 * Value object: maxTickets, the maximum number of tickets Group 3 may sell (spec §1.1 note).
 * Always > 0, always ≤ the capacity of the place, and for a PUBLISHED event never below the
 * tickets already sold.
 */
export class TicketLimit {
  private constructor(readonly value: number) {}

  static of(maxTickets: number): TicketLimit {
    if (!Number.isInteger(maxTickets) || maxTickets <= 0) {
      throw new InvalidEventDataError('invalid-max-tickets', 'maxTickets must be an integer > 0');
    }
    return new TicketLimit(maxTickets);
  }

  /** maxTickets ≤ capacity of the place, otherwise 409. */
  assertFitsIn(capacity: number): void {
    if (this.value > capacity) {
      throw new CapacityExceededError(this.value, capacity);
    }
  }

  /** maxTickets ≥ tickets already sold, otherwise 409. */
  assertCovers(ticketsSold: number): void {
    if (this.value < ticketsSold) {
      throw new TicketsAlreadySoldError(this.value, ticketsSold);
    }
  }

  isLowerThan(other: TicketLimit): boolean {
    return this.value < other.value;
  }

  equals(other: TicketLimit): boolean {
    return this.value === other.value;
  }
}

/** Value object: minAge, optional and informational (spec §1.3). */
export class MinimumAge {
  private constructor(readonly years: number) {}

  static of(years: number): MinimumAge {
    if (!Number.isInteger(years) || years < 0) {
      throw new InvalidEventDataError('invalid-min-age', 'minAge must be an integer >= 0');
    }
    return new MinimumAge(years);
  }

  /** null/undefined mean "no minimum age". */
  static optional(years: number | null | undefined): MinimumAge | null {
    return years === null || years === undefined ? null : MinimumAge.of(years);
  }

  equals(other: MinimumAge): boolean {
    return this.years === other.years;
  }
}

export interface EventDetailsInput {
  title: string;
  description: string;
  category: string;
  maxTickets: number;
  minAge?: number | null | undefined;
}

/**
 * Value object: the editable data of an event (spec FR2): title, description, category,
 * minimum age and maximum number of tickets. Dates are not here: they change only through
 * postponing (see EventSchedule).
 */
export class EventDetails {
  static readonly TITLE_MAX_LENGTH = 200;
  static readonly DESCRIPTION_MAX_LENGTH = 5000;

  private constructor(
    readonly title: string,
    readonly description: string,
    readonly category: EventCategory,
    readonly ticketLimit: TicketLimit,
    readonly minimumAge: MinimumAge | null,
  ) {}

  static create(input: EventDetailsInput): EventDetails {
    const title = input.title.trim();
    if (title.length === 0 || title.length > EventDetails.TITLE_MAX_LENGTH) {
      throw new InvalidEventDataError(
        'invalid-title',
        `title must have between 1 and ${EventDetails.TITLE_MAX_LENGTH} characters`,
      );
    }
    if (input.description.length > EventDetails.DESCRIPTION_MAX_LENGTH) {
      throw new InvalidEventDataError(
        'invalid-description',
        `description must have at most ${EventDetails.DESCRIPTION_MAX_LENGTH} characters`,
      );
    }
    return new EventDetails(
      title,
      input.description,
      EventCategory.parse(input.category),
      TicketLimit.of(input.maxTickets),
      MinimumAge.optional(input.minAge),
    );
  }
}

/** What updateEvent must fetch from other groups before the edit can be checked. */
export interface EditRequirements {
  readonly placeChanges: boolean;
  /** Capacity of the place the event will have (GET /venues/{venueId}, Group 5). */
  readonly placeCapacity: boolean;
  /** Number of tickets already sold (Group 3). Only when tickets are on sale. */
  readonly ticketsSold: boolean;
}

/** The external facts listed by EditRequirements, once fetched. */
export interface EditFacts {
  readonly placeCapacity?: number | undefined;
  readonly ticketsSold?: number | undefined;
}

/**
 * Value object: an updateEvent request (spec §2.3): new details and, optionally, a new venue.
 * Dates are not part of it: they change only through postponing (FR2).
 */
export class EventEdit {
  private constructor(
    readonly details: EventDetails,
    readonly placeId: string | undefined,
  ) {}

  static create(input: EventDetailsInput & { placeId?: string | undefined }): EventEdit {
    return new EventEdit(EventDetails.create(input), input.placeId);
  }

  /** A placeId equal to the current one means "keep the place". */
  changesPlaceOf(booking: PlaceBooking | null): boolean {
    return this.placeId !== undefined && !(booking?.isAt(this.placeId) ?? false);
  }
}
