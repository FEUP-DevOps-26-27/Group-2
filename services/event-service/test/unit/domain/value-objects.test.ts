import { describe, expect, it } from 'vitest';
import {
  CapacityExceededError,
  DomainError,
  EventNotFoundError,
  InvalidEventDataError,
  TicketsAlreadySoldError,
} from '../../../src/domain/errors.js';
import {
  EventCategory,
  EventDetails,
  EventEdit,
  MinimumAge,
  TicketLimit,
} from '../../../src/domain/event-details.js';
import { CancellationReason } from '../../../src/domain/event-lifecycle.js';
import { BookingDays, EventSchedule } from '../../../src/domain/event-schedule.js';
import { BookingCancellation, PlaceBooking, Venue } from '../../../src/domain/place.js';

const code = (c: string) => expect.objectContaining({ code: c, kind: 'validation' });

describe('EventCategory', () => {
  it('parses the five categories of the spec', () => {
    expect(EventCategory.values().map((c) => c.value)).toEqual([
      'MUSIC',
      'THEATER',
      'SPORTS',
      'CONFERENCE',
      'OTHER',
    ]);
    expect(EventCategory.parse('SPORTS')).toBe(EventCategory.SPORTS);
    expect(EventCategory.parse('MUSIC').equals(EventCategory.MUSIC)).toBe(true);
    expect(EventCategory.THEATER.toString()).toBe('THEATER');
  });

  it('rejects anything else', () => {
    expect(() => EventCategory.parse('sports')).toThrow(code('invalid-category'));
  });
});

describe('TicketLimit', () => {
  it('must be an integer > 0', () => {
    expect(TicketLimit.of(1).value).toBe(1);
    expect(() => TicketLimit.of(0)).toThrow(code('invalid-max-tickets'));
    expect(() => TicketLimit.of(1.5)).toThrow(code('invalid-max-tickets'));
  });

  it('fits in a capacity and covers sold tickets, or fails with 409', () => {
    const limit = TicketLimit.of(100);
    expect(() => limit.assertFitsIn(100)).not.toThrow();
    expect(() => limit.assertFitsIn(99)).toThrow(CapacityExceededError);
    expect(() => limit.assertCovers(100)).not.toThrow();
    expect(() => limit.assertCovers(101)).toThrow(TicketsAlreadySoldError);
  });

  it('compares', () => {
    expect(TicketLimit.of(1).isLowerThan(TicketLimit.of(2))).toBe(true);
    expect(TicketLimit.of(2).equals(TicketLimit.of(2))).toBe(true);
  });
});

describe('MinimumAge', () => {
  it('is optional and >= 0', () => {
    expect(MinimumAge.optional(undefined)).toBeNull();
    expect(MinimumAge.optional(null)).toBeNull();
    expect(MinimumAge.optional(0)?.years).toBe(0);
    expect(MinimumAge.of(18).equals(MinimumAge.of(18))).toBe(true);
    expect(() => MinimumAge.of(-1)).toThrow(code('invalid-min-age'));
  });
});

describe('EventDetails', () => {
  const input = { title: '  Concert ', description: 'x', category: 'MUSIC', maxTickets: 10 };

  it('trims the title and builds the nested value objects', () => {
    const d = EventDetails.create({ ...input, minAge: 16 });
    expect(d.title).toBe('Concert');
    expect(d.category).toBe(EventCategory.MUSIC);
    expect(d.ticketLimit.value).toBe(10);
    expect(d.minimumAge?.years).toBe(16);
  });

  it.each([
    ['empty title', { title: ' ' }, 'invalid-title'],
    ['long title', { title: 'x'.repeat(201) }, 'invalid-title'],
    ['long description', { description: 'x'.repeat(5001) }, 'invalid-description'],
  ])('rejects %s', (_label, overrides, c) => {
    expect(() => EventDetails.create({ ...input, ...overrides })).toThrow(code(c));
  });
});

describe('EventSchedule', () => {
  const start = new Date('2027-01-10T20:00:00Z');
  const end = new Date('2027-01-10T23:00:00Z');

  it('needs valid dates with start < end', () => {
    expect(() => EventSchedule.create(end, start)).toThrow(code('invalid-dates'));
    expect(() => EventSchedule.create(start, start)).toThrow(code('invalid-dates'));
    expect(() => EventSchedule.create(new Date('nope'), end)).toThrow(InvalidEventDataError);
  });

  it('answers questions about time', () => {
    const s = EventSchedule.create(start, end);
    const middle = new Date('2027-01-10T21:00:00Z');
    expect(s.startsAfter(middle)).toBe(false);
    expect(s.endsAfter(middle)).toBe(true);
    expect(s.hasEndedBy(middle)).toBe(false);
    expect(s.hasEndedBy(new Date('2027-01-11T00:00:00Z'))).toBe(true);
    expect(s.startDateTime).toEqual(start);
    expect(s.equals(EventSchedule.create(start, end))).toBe(true);
  });

  it('is immutable: returned dates are copies', () => {
    const s = EventSchedule.create(start, end);
    s.startDateTime.setFullYear(2000);
    expect(s.startDateTime).toEqual(start);
  });

  it('needs a Rebooking only when the Lisbon days change', () => {
    const s = EventSchedule.create(start, end);
    const laterSameDay = EventSchedule.create(
      new Date('2027-01-10T21:00:00Z'),
      new Date('2027-01-10T23:30:00Z'),
    );
    const overMidnight = EventSchedule.create(start, new Date('2027-01-11T01:00:00Z'));
    expect(s.needsRebookingToMoveTo(laterSameDay)).toBe(false);
    expect(s.needsRebookingToMoveTo(overMidnight)).toBe(true);
  });
});

describe('Venue and PlaceBooking', () => {
  const venue = Venue.of({ placeId: 'v1', name: 'Coliseu', city: 'Porto', capacity: 100 });

  it('a venue checks a ticket limit against its capacity', () => {
    expect(() => venue.assertCanHold(TicketLimit.of(100))).not.toThrow();
    expect(() => venue.assertCanHold(TicketLimit.of(101))).toThrow(CapacityExceededError);
  });

  it('rejects a nonsensical capacity from Group 5', () => {
    expect(() => Venue.of({ placeId: 'v', name: 'n', city: 'c', capacity: -1 })).toThrow();
  });

  it('a booking is created for a venue and evolves immutably', () => {
    const b = PlaceBooking.forVenue(venue, 'r1');
    expect(b.isAt('v1')).toBe(true);
    expect(b.hasReservation('r1')).toBe(true);
    expect(b.hasPlaceCopyOf({ placeId: 'v1', name: b.placeName, city: b.city })).toBe(true);
    expect(b.hasPlaceCopyOf({ placeId: 'v1', name: 'other', city: b.city })).toBe(false);
    expect(b.hasPlaceCopyOf({ placeId: 'v2', name: b.placeName, city: b.city })).toBe(false);
    const rebooked = b.withReservation('r2');
    expect(rebooked.reservationId).toBe('r2');
    expect(b.reservationId).toBe('r1');
    const refreshed = b.withPlaceCopyFrom({ name: 'Coliseu Porto', city: 'Porto' });
    expect(refreshed.placeName).toBe('Coliseu Porto');
    expect(refreshed.equals(b)).toBe(false);
    expect(
      b.equals(
        PlaceBooking.of({
          placeId: 'v1',
          reservationId: 'r1',
          placeName: 'Coliseu',
          city: 'Porto',
        }),
      ),
    ).toBe(true);
  });
});

describe('CancellationReason', () => {
  it('is trimmed and limited in length', () => {
    expect(CancellationReason.of('  sick ').value).toBe('sick');
    expect(CancellationReason.VENUE_CANCELLED.toString()).toBe('VENUE_CANCELLED');
    expect(() => CancellationReason.of(' ')).toThrow(code('invalid-reason'));
    expect(() => CancellationReason.of('x'.repeat(501))).toThrow(code('invalid-reason'));
  });
});

describe('BookingCancellation', () => {
  const booking = PlaceBooking.of({ placeId: 'v', reservationId: 'r1', placeName: 'n', city: 'c' });

  it('knows when we caused it and which booking it concerns', () => {
    expect(
      BookingCancellation.of({ bookingId: 'r1', cancelledBy: 'events' }).wasCausedByThisService(),
    ).toBe(true);
    const fromVenue = BookingCancellation.of({ bookingId: 'r1', cancelledBy: 'venue-manager' });
    expect(fromVenue.wasCausedByThisService()).toBe(false);
    expect(fromVenue.concerns(booking)).toBe(true);
    expect(fromVenue.concerns(booking.withReservation('r2'))).toBe(false);
    expect(fromVenue.concerns(null)).toBe(false);
  });
});

describe('EventEdit', () => {
  const base = { title: 't', description: '', category: 'OTHER', maxTickets: 1 };
  const booking = PlaceBooking.of({ placeId: 'v1', reservationId: 'r', placeName: 'n', city: 'c' });

  it('changes the place only for a different, given placeId', () => {
    expect(EventEdit.create(base).changesPlaceOf(booking)).toBe(false);
    expect(EventEdit.create({ ...base, placeId: 'v1' }).changesPlaceOf(booking)).toBe(false);
    expect(EventEdit.create({ ...base, placeId: 'v2' }).changesPlaceOf(booking)).toBe(true);
    expect(EventEdit.create({ ...base, placeId: 'v1' }).changesPlaceOf(null)).toBe(true);
  });
});

describe('errors', () => {
  it('EventNotFoundError is a not_found domain error', () => {
    const err = new EventNotFoundError('e1');
    expect(err).toBeInstanceOf(DomainError);
    expect(err.kind).toBe('not_found');
    expect(err.name).toBe('EventNotFoundError');
  });
});

const lisbon = (iso: string) => BookingDays.lisbonDateOf(new Date(iso));

describe('BookingDays.lisbonDateOf', () => {
  it('uses UTC+0 in winter', () => {
    expect(lisbon('2026-01-15T23:30:00Z')).toBe('2026-01-15');
  });

  it('uses UTC+1 in summer (23:30Z is already the next day in Lisbon)', () => {
    expect(lisbon('2026-07-15T23:30:00Z')).toBe('2026-07-16');
  });

  it('handles the spring-forward night (29 March 2026)', () => {
    expect(lisbon('2026-03-28T23:30:00Z')).toBe('2026-03-28'); // still WET
    expect(lisbon('2026-03-29T23:30:00Z')).toBe('2026-03-30'); // WEST
  });

  it('handles the fall-back night (25 October 2026)', () => {
    expect(lisbon('2026-10-24T23:30:00Z')).toBe('2026-10-25'); // WEST
    expect(lisbon('2026-10-25T23:30:00Z')).toBe('2026-10-25'); // WET
  });
});

describe('BookingDays.between', () => {
  it('books two days for an event from 20:00 to 02:00 (spec §1.3)', () => {
    const days = BookingDays.between(
      new Date('2026-01-10T20:00:00Z'),
      new Date('2026-01-11T02:00:00Z'),
    );
    expect(days.firstDay).toBe('2026-01-10');
    expect(days.lastDay).toBe('2026-01-11');
  });

  it('compares by value', () => {
    const a = BookingDays.between(new Date('2026-01-10T10:00Z'), new Date('2026-01-10T18:00Z'));
    const sameDays = BookingDays.between(
      new Date('2026-01-10T08:00Z'),
      new Date('2026-01-10T20:00Z'),
    );
    const otherDays = BookingDays.between(
      new Date('2026-01-10T08:00Z'),
      new Date('2026-01-11T20:00Z'),
    );
    expect(a.equals(sameDays)).toBe(true);
    expect(a.equals(otherDays)).toBe(false);
  });
});
