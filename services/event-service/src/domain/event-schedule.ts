import { InvalidEventDataError } from './errors.js';

// When an event happens: its dates, and the whole Lisbon days booked with Group 5 (spec §1.3).

/**
 * Value object: the whole days Group 5 (Places) books for an event (spec §1.3).
 *
 * Group 5 books venues for whole days in Europe/Lisbon. firstDay / lastDay are the Lisbon
 * calendar dates of startDateTime / endDateTime, both included. They are computed every time we
 * call Group 5 and never stored. Intl does the time-zone conversion, so daylight-saving changes
 * come from the runtime's time-zone database, not from hand-written offsets.
 */
export class BookingDays {
  static readonly TIME_ZONE = 'Europe/Lisbon';

  private static readonly FORMAT = new Intl.DateTimeFormat('en-CA', {
    timeZone: BookingDays.TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  /** Both are ISO calendar dates, e.g. "2026-03-29". */
  private constructor(
    readonly firstDay: string,
    readonly lastDay: string,
  ) {}

  /** An event from 20:00 to 02:00 (Lisbon) books two days. */
  static between(start: Date, end: Date): BookingDays {
    return new BookingDays(BookingDays.lisbonDateOf(start), BookingDays.lisbonDateOf(end));
  }

  /** The Europe/Lisbon calendar date of an instant. */
  static lisbonDateOf(instant: Date): string {
    const parts = BookingDays.FORMAT.formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  }

  equals(other: BookingDays): boolean {
    return this.firstDay === other.firstDay && this.lastDay === other.lastDay;
  }
}

/** Value object: when the event happens (startDateTime < endDateTime, stored in UTC). */
export class EventSchedule {
  private readonly start: number;
  private readonly end: number;

  private constructor(start: Date, end: Date) {
    this.start = start.getTime();
    this.end = end.getTime();
  }

  static create(start: Date, end: Date): EventSchedule {
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new InvalidEventDataError(
        'invalid-dates',
        'startDateTime and endDateTime must be valid dates',
      );
    }
    if (start.getTime() >= end.getTime()) {
      throw new InvalidEventDataError('invalid-dates', 'startDateTime must be before endDateTime');
    }
    return new EventSchedule(start, end);
  }

  get startDateTime(): Date {
    return new Date(this.start);
  }

  get endDateTime(): Date {
    return new Date(this.end);
  }

  startsAfter(instant: Date): boolean {
    return this.start > instant.getTime();
  }

  endsAfter(instant: Date): boolean {
    return this.end > instant.getTime();
  }

  hasEndedBy(instant: Date): boolean {
    return this.end < instant.getTime();
  }

  bookingDays(): BookingDays {
    return BookingDays.between(this.startDateTime, this.endDateTime);
  }

  /** Moving to `other` needs a Rebooking only if the booked Lisbon days change (spec §4.3). */
  needsRebookingToMoveTo(other: EventSchedule): boolean {
    return !this.bookingDays().equals(other.bookingDays());
  }

  equals(other: EventSchedule): boolean {
    return this.start === other.start && this.end === other.end;
  }
}
