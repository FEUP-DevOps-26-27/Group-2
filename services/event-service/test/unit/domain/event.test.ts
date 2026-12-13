import { describe, expect, it } from 'vitest';
import {
  EventCancelled,
  EventCompleted,
  EventPlaceChanged,
  EventPostponed,
  EventPublished,
  EventUpdated,
} from '../../../src/domain/domain-events.js';
import {
  CapacityExceededError,
  EventAlreadyStartedError,
  InvalidEventStateError,
  NoPlaceBookedError,
  NotEventOwnerError,
  TicketsAlreadySoldError,
} from '../../../src/domain/errors.js';
import {
  EventDetails,
  EventEdit,
  type EventDetailsInput,
} from '../../../src/domain/event-details.js';
import { CancellationReason, type EventStatus } from '../../../src/domain/event-lifecycle.js';
import { EventSchedule } from '../../../src/domain/event-schedule.js';
import { Event, type EventSnapshot } from '../../../src/domain/event.js';
import { BookingCancellation, PlaceBooking, Venue } from '../../../src/domain/place.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const AFTER_END = new Date('2027-01-11T00:00:00Z');
const PROMOTER = 'promoter-1';
const OTHER_USER = 'user-2';
const START = new Date('2027-01-10T20:00:00Z');
const END = new Date('2027-01-10T23:00:00Z');

const VENUE = Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 });
const BIG_VENUE = Venue.of({ placeId: 'venue-2', name: 'Altice', city: 'Lisboa', capacity: 1000 });

const DETAILS: EventDetailsInput = {
  title: 'Concert',
  description: 'A concert',
  category: 'MUSIC',
  maxTickets: 100,
  minAge: null,
};

const schedule = (start: string, end: string) =>
  EventSchedule.create(new Date(start), new Date(end));

function draft(): Event {
  return Event.create({
    eventId: 'event-1',
    promoterId: PROMOTER,
    details: EventDetails.create(DETAILS),
    schedule: EventSchedule.create(START, END),
    now: NOW,
  });
}

function booked(): Event {
  const e = draft();
  e.bookPlace(VENUE, 'booking-1');
  return e;
}

function published(): Event {
  const e = booked();
  e.publish(VENUE, NOW);
  e.pullDomainEvents();
  return e;
}

function inStatus(status: EventStatus): Event {
  return Event.fromSnapshot({ ...published().toSnapshot(), status });
}

const edit = (overrides: Partial<EventDetailsInput> & { placeId?: string } = {}) =>
  EventEdit.create({ ...DETAILS, ...overrides });

describe('create (createEvent)', () => {
  it('creates a DRAFT without a place, at version 0, recording nothing', () => {
    const e = draft();
    expect(e.status).toBe('DRAFT');
    expect(e.booking).toBeNull();
    expect(e.reservationId).toBeNull();
    expect(e.version).toBe(0);
    expect(e.isFinal()).toBe(false);
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('needs a start in the future', () => {
    expect(() =>
      Event.create({
        eventId: 'e',
        promoterId: PROMOTER,
        details: EventDetails.create(DETAILS),
        schedule: schedule('2026-11-30T00:00:00Z', '2027-01-01T00:00:00Z'),
        now: NOW,
      }),
    ).toThrow(expect.objectContaining({ code: 'start-in-past' }));
  });
});

describe('ownership and visibility', () => {
  it('checks the owner against the user id', () => {
    const e = draft();
    expect(e.isOwnedBy(PROMOTER)).toBe(true);
    expect(e.isOwnedBy(undefined)).toBe(false);
    expect(() => e.assertOwnedBy(OTHER_USER)).toThrow(NotEventOwnerError);
    expect(() => e.assertOwnedBy(PROMOTER)).not.toThrow();
  });

  it('shows a DRAFT only to its owner; other states are public', () => {
    expect(draft().isVisibleTo(PROMOTER)).toBe(true);
    expect(draft().isVisibleTo(OTHER_USER)).toBe(false);
    expect(published().isVisibleTo(undefined)).toBe(true);
  });
});

describe('requestPlaces', () => {
  it('is only allowed for a DRAFT', () => {
    expect(() => draft().assertCanRequestPlaces()).not.toThrow();
    expect(() => published().assertCanRequestPlaces()).toThrow(InvalidEventStateError);
  });

  it('offers venues that hold at least maxTickets', () => {
    const e = draft();
    const venue = (capacity: number) => Venue.of({ placeId: 'v', name: 'n', city: 'c', capacity });
    expect(e.minVenueCapacity).toBe(100);
    expect(e.canBeHeldAt(venue(100))).toBe(true);
    expect(e.canBeHeldAt(venue(99))).toBe(false);
  });
});

describe('bookPlace', () => {
  it('stores the booking and the place copy', () => {
    const e = booked();
    expect(e.booking?.equals(PlaceBooking.forVenue(VENUE, 'booking-1'))).toBe(true);
    expect(e.reservationId).toBe('booking-1');
  });

  it('replaces a previous booking (Rebooking)', () => {
    const e = booked();
    e.bookPlace(BIG_VENUE, 'booking-2');
    expect(e.booking?.isAt('venue-2')).toBe(true);
    expect(e.reservationId).toBe('booking-2');
  });

  it('refuses a venue smaller than maxTickets', () => {
    const small = Venue.of({ placeId: 'v', name: 'n', city: 'c', capacity: 99 });
    expect(() => draft().checkBooking(small)).toThrow(CapacityExceededError);
  });

  it('only books for a DRAFT', () => {
    expect(() => published().bookPlace(BIG_VENUE, 'b')).toThrow(InvalidEventStateError);
  });
});

describe('publish (publishEvent)', () => {
  it('moves DRAFT to PUBLISHED, refreshes the place copy and records EventPublished', () => {
    const e = booked();
    const renamed = Venue.of({
      placeId: 'venue-1',
      name: 'Coliseu Porto',
      city: 'Porto',
      capacity: 500,
    });
    e.publish(renamed, NOW);
    expect(e.status).toBe('PUBLISHED');
    expect(e.booking?.placeName).toBe('Coliseu Porto');

    const recorded = e.pullDomainEvents();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toBeInstanceOf(EventPublished);
    expect(recorded[0]).toMatchObject({
      type: 'EventPublished',
      eventId: 'event-1',
      promoterId: PROMOTER,
      title: 'Concert',
      category: 'MUSIC',
      minAge: null,
      maxTickets: 100,
      placeId: 'venue-1',
      reservationId: 'booking-1',
      startDateTime: START,
      endDateTime: END,
    });
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('needs a booked place', () => {
    expect(() => draft().publish(VENUE, NOW)).toThrow(NoPlaceBookedError);
  });

  it('needs a start in the future', () => {
    expect(() => booked().publish(VENUE, START)).toThrow(EventAlreadyStartedError);
  });

  it('checks maxTickets against the current capacity and changes nothing on failure', () => {
    const e = booked();
    const shrunk = Venue.of({ placeId: 'venue-1', name: 'n', city: 'c', capacity: 50 });
    expect(() => e.publish(shrunk, NOW)).toThrow(CapacityExceededError);
    expect(e.status).toBe('DRAFT');
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('only publishes a DRAFT', () => {
    expect(() => published().publish(VENUE, NOW)).toThrow(InvalidEventStateError);
  });

  it('checkPublish checks the same preconditions without a venue', () => {
    expect(() => booked().checkPublish(NOW)).not.toThrow();
    expect(() => draft().checkPublish(NOW)).toThrow(NoPlaceBookedError);
    expect(() => booked().checkPublish(START)).toThrow(EventAlreadyStartedError);
    expect(() => published().checkPublish(NOW)).toThrow(InvalidEventStateError);
  });
});

describe('changeDetails (updateEvent)', () => {
  it('needs nothing external for a DRAFT without a place', () => {
    const e = draft();
    const change = edit({ maxTickets: 300, title: 'New' });
    expect(e.editRequirements(change)).toEqual({
      placeChanges: false,
      placeCapacity: false,
      ticketsSold: false,
    });
    e.changeDetails(change, {});
    expect(e.details.title).toBe('New');
    expect(e.details.ticketLimit.value).toBe(300);
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('checks the capacity when maxTickets changes on a booked event', () => {
    const e = booked();
    const change = edit({ maxTickets: 600 });
    expect(e.editRequirements(change)).toMatchObject({ placeCapacity: true, ticketsSold: false });
    expect(() => e.checkEdit(change, { placeCapacity: 500 })).toThrow(CapacityExceededError);
    expect(() => e.checkEdit(change, {})).toThrow(/placeCapacity is required/);
  });

  it('checks sold tickets when a PUBLISHED event lowers maxTickets', () => {
    const e = published();
    const change = edit({ maxTickets: 40 });
    expect(e.editRequirements(change)).toEqual({
      placeChanges: false,
      placeCapacity: true,
      ticketsSold: true,
    });
    expect(() => e.checkEdit(change, { placeCapacity: 500, ticketsSold: 41 })).toThrow(
      TicketsAlreadySoldError,
    );
    expect(() => e.checkEdit(change, { placeCapacity: 500 })).toThrow(/ticketsSold is required/);
    e.changeDetails(change, { placeCapacity: 500, ticketsSold: 40 });
    expect(e.details.ticketLimit.value).toBe(40);
  });

  it('does not need sold tickets when a PUBLISHED event raises maxTickets', () => {
    expect(published().editRequirements(edit({ maxTickets: 200 })).ticketsSold).toBe(false);
  });

  it('changes the place of a PUBLISHED event and records EventPlaceChanged', () => {
    const e = published();
    const change = edit({ placeId: 'venue-2' });
    expect(e.editRequirements(change)).toEqual({
      placeChanges: true,
      placeCapacity: true,
      ticketsSold: true,
    });
    e.changeDetails(
      change,
      { placeCapacity: 1000, ticketsSold: 10 },
      PlaceBooking.forVenue(BIG_VENUE, 'booking-2'),
    );
    expect(e.reservationId).toBe('booking-2');
    expect(e.status).toBe('PUBLISHED');

    const [changed] = e.pullDomainEvents();
    expect(changed).toBeInstanceOf(EventPlaceChanged);
    expect(changed).toMatchObject({
      eventId: 'event-1',
      previousPlaceId: 'venue-1',
      newPlaceId: 'venue-2',
      newReservationId: 'booking-2',
      placeName: 'Altice',
      city: 'Lisboa',
      maxTickets: 100,
    });
  });

  it('changes the place of a DRAFT without announcing it', () => {
    const e = draft();
    e.changeDetails(
      edit({ placeId: 'venue-2' }),
      { placeCapacity: 1000 },
      PlaceBooking.forVenue(BIG_VENUE, 'b2'),
    );
    expect(e.booking?.isAt('venue-2')).toBe(true);
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('treats the current placeId as "keep the place"', () => {
    expect(booked().editRequirements(edit({ placeId: 'venue-1' })).placeChanges).toBe(false);
  });

  it('refuses to change the place without the matching new booking', () => {
    const e = draft();
    const change = edit({ placeId: 'venue-2' });
    expect(() => e.changeDetails(change, { placeCapacity: 1000 })).toThrow(/no booking/);
    expect(() =>
      e.changeDetails(change, { placeCapacity: 1000 }, PlaceBooking.forVenue(VENUE, 'b')),
    ).toThrow(/no booking/);
  });

  it('refuses edits of COMPLETED and CANCELLED events', () => {
    for (const status of ['COMPLETED', 'CANCELLED'] as const) {
      expect(() => inStatus(status).checkEdit(edit(), {})).toThrow(InvalidEventStateError);
    }
  });

  it('assertCanBeUpdated allows DRAFT and PUBLISHED only', () => {
    expect(() => draft().assertCanBeUpdated()).not.toThrow();
    expect(() => published().assertCanBeUpdated()).not.toThrow();
    for (const status of ['COMPLETED', 'CANCELLED'] as const) {
      expect(() => inStatus(status).assertCanBeUpdated()).toThrow(InvalidEventStateError);
    }
  });

  it('records EventUpdated with both current values when a PUBLISHED event changes title', () => {
    const e = published();
    e.changeDetails(edit({ title: 'Concert (moved)' }), {});
    const recorded = e.pullDomainEvents();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toBeInstanceOf(EventUpdated);
    expect(recorded[0]).toMatchObject({
      type: 'EventUpdated',
      eventId: 'event-1',
      title: 'Concert (moved)',
      maxTickets: 100,
    });
  });

  it('records EventUpdated when a PUBLISHED event changes maxTickets', () => {
    const e = published();
    e.changeDetails(edit({ maxTickets: 200 }), { placeCapacity: 500 });
    expect(e.pullDomainEvents()).toMatchObject([
      { type: 'EventUpdated', title: 'Concert', maxTickets: 200 },
    ]);
  });

  it('records nothing when a PUBLISHED event changes neither title nor maxTickets', () => {
    const e = published();
    e.changeDetails(edit({ description: 'Other text', category: 'THEATER', minAge: 18 }), {});
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('records only EventPlaceChanged when the place changes too', () => {
    const e = published();
    e.changeDetails(
      edit({ title: 'New', placeId: 'venue-2' }),
      { placeCapacity: 1000, ticketsSold: 0 },
      PlaceBooking.forVenue(BIG_VENUE, 'booking-2'),
    );
    expect(e.pullDomainEvents().map((d) => d.type)).toEqual(['EventPlaceChanged']);
  });

  it('does not announce title changes of a DRAFT', () => {
    const e = draft();
    e.changeDetails(edit({ title: 'New' }), {});
    expect(e.pullDomainEvents()).toEqual([]);
  });
});

describe('deleteEvent', () => {
  it('only deletes a DRAFT', () => {
    expect(() => draft().assertCanBeDeleted()).not.toThrow();
    expect(() => published().assertCanBeDeleted()).toThrow(InvalidEventStateError);
  });
});

describe('postpone (postponeEvent)', () => {
  const sameDayLater = schedule('2027-01-10T21:00:00Z', '2027-01-10T23:30:00Z');
  const nextWeek = schedule('2027-01-17T20:00:00Z', '2027-01-17T23:00:00Z');

  it('keeps the booking when only the time changes', () => {
    const e = published();
    expect(e.needsRebookingFor(sameDayLater)).toBe(false);
    e.postpone(sameDayLater, NOW);
    expect(e.status).toBe('PUBLISHED');
    expect(e.reservationId).toBe('booking-1');
    expect(e.schedule.equals(sameDayLater)).toBe(true);

    const [postponed] = e.pullDomainEvents();
    expect(postponed).toBeInstanceOf(EventPostponed);
    expect(postponed).toMatchObject({
      eventId: 'event-1',
      reservationId: 'booking-1',
      previousStartDateTime: START,
      previousEndDateTime: END,
      newStartDateTime: sameDayLater.startDateTime,
      newEndDateTime: sameDayLater.endDateTime,
    });
  });

  it('takes the new reservationId when the days change (Rebooking)', () => {
    const e = published();
    expect(e.needsRebookingFor(nextWeek)).toBe(true);
    expect(() => e.postpone(nextWeek, NOW)).toThrow(/no new reservationId/);
    e.postpone(nextWeek, NOW, 'booking-9');
    expect(e.reservationId).toBe('booking-9');
    expect(e.pullDomainEvents()[0]).toMatchObject({ reservationId: 'booking-9' });
  });

  it('needs the new end in the future', () => {
    const past = schedule('2026-11-01T00:00:00Z', '2026-11-30T00:00:00Z');
    expect(() => published().checkPostpone(past, NOW)).toThrow(
      expect.objectContaining({ code: 'end-in-past' }),
    );
  });

  it('only postpones a PUBLISHED event', () => {
    expect(() => booked().postpone(nextWeek, NOW, 'b')).toThrow(InvalidEventStateError);
    expect(draft().needsRebookingFor(nextWeek)).toBe(false);
  });
});

describe('cancel (cancelEvent)', () => {
  it('moves PUBLISHED to CANCELLED and records EventCancelled', () => {
    const e = published();
    e.cancel(CancellationReason.of('Artist sick'));
    expect(e.status).toBe('CANCELLED');
    expect(e.isFinal()).toBe(true);
    const [cancelled] = e.pullDomainEvents();
    expect(cancelled).toBeInstanceOf(EventCancelled);
    expect(cancelled).toMatchObject({
      eventId: 'event-1',
      reason: 'Artist sick',
      reservationId: 'booking-1',
    });
  });

  it('never cancels a DRAFT (it is deleted instead) nor a final event', () => {
    expect(() => draft().cancel(CancellationReason.of('x'))).toThrow(InvalidEventStateError);
    expect(() => inStatus('COMPLETED').cancel(CancellationReason.of('x'))).toThrow(
      InvalidEventStateError,
    );
  });
});

describe('complete (Event Ends job)', () => {
  it('completes a PUBLISHED event whose end has passed', () => {
    const e = published();
    expect(e.isDueForCompletion(NOW)).toBe(false);
    expect(e.isDueForCompletion(AFTER_END)).toBe(true);
    e.complete(AFTER_END);
    expect(e.status).toBe('COMPLETED');
    const [completed] = e.pullDomainEvents();
    expect(completed).toBeInstanceOf(EventCompleted);
    expect(completed).toMatchObject({
      eventId: 'event-1',
      placeId: 'venue-1',
      completedAt: AFTER_END,
    });
  });

  it('refuses before the end', () => {
    expect(() => published().complete(NOW)).toThrow(expect.objectContaining({ code: 'not-ended' }));
  });

  it('refuses other states', () => {
    expect(booked().isDueForCompletion(AFTER_END)).toBe(false);
    expect(() => booked().complete(AFTER_END)).toThrow(InvalidEventStateError);
    expect(() => inStatus('CANCELLED').complete(AFTER_END)).toThrow(InvalidEventStateError);
  });
});

describe('handleBookingCancelled (BookingCancelled consumer)', () => {
  const byVenueManager = BookingCancellation.of({
    bookingId: 'booking-1',
    cancelledBy: 'venue-manager',
  });

  it('ignores cancellations caused by this service or about another booking', () => {
    const e = published();
    const ours = BookingCancellation.of({ bookingId: 'booking-1', cancelledBy: 'events' });
    const old = BookingCancellation.of({ bookingId: 'old', cancelledBy: 'venue-manager' });
    expect(e.handleBookingCancelled(ours)).toBe('ignored');
    expect(e.handleBookingCancelled(old)).toBe('ignored');
    expect(e.status).toBe('PUBLISHED');
  });

  it('removes the place data of a DRAFT', () => {
    const e = booked();
    expect(e.handleBookingCancelled(byVenueManager)).toBe('place-released');
    expect(e.status).toBe('DRAFT');
    expect(e.booking).toBeNull();
    expect(e.pullDomainEvents()).toEqual([]);
  });

  it('cancels a PUBLISHED event with reason VENUE_CANCELLED', () => {
    const e = published();
    expect(e.handleBookingCancelled(byVenueManager)).toBe('cancelled');
    expect(e.status).toBe('CANCELLED');
    expect(e.pullDomainEvents()[0]).toMatchObject({
      type: 'EventCancelled',
      reason: 'VENUE_CANCELLED',
    });
  });

  it('does not affect COMPLETED or CANCELLED events', () => {
    for (const status of ['COMPLETED', 'CANCELLED'] as const) {
      const e = inStatus(status);
      expect(e.handleBookingCancelled(byVenueManager)).toBe('ignored');
      expect(e.status).toBe(status);
    }
  });
});

describe('persistence', () => {
  it('round-trips every state through a snapshot, keeping the version', () => {
    for (const status of ['PUBLISHED', 'COMPLETED', 'CANCELLED'] as const) {
      const snapshot: EventSnapshot = {
        ...published().toSnapshot(),
        status,
        minAge: 12,
        version: 7,
      };
      expect(Event.fromSnapshot(snapshot).toSnapshot()).toEqual(snapshot);
    }
    const noPlace = draft().toSnapshot();
    expect(noPlace).toMatchObject({ placeId: null, reservationId: null, city: null });
    expect(Event.fromSnapshot(noPlace).booking).toBeNull();
  });

  it('refuses stored data that breaks the invariant (only a DRAFT may have no place)', () => {
    const corrupt = { ...draft().toSnapshot(), status: 'PUBLISHED' as const };
    expect(() => Event.fromSnapshot(corrupt)).toThrow(/must have a booked place/);
  });

  it('refreshPlaceCopy updates the copy and says whether it changed', () => {
    const e = booked();
    const placeId = e.booking!.placeId;
    expect(e.refreshPlaceCopy({ placeId, name: 'Coliseu Porto', city: 'Porto' })).toBe(true);
    expect(e.booking?.placeName).toBe('Coliseu Porto');
    expect(e.refreshPlaceCopy({ placeId, name: 'Coliseu Porto', city: 'Porto' })).toBe(false);
  });

  it('refreshPlaceCopy ignores a venue that is not the booked place, and does nothing without a place', () => {
    const e = booked();
    const before = e.booking;
    expect(e.refreshPlaceCopy({ placeId: 'other-venue', name: 'x', city: 'y' })).toBe(false);
    expect(e.booking).toBe(before);
    const d = draft();
    expect(d.refreshPlaceCopy({ placeId: 'any', name: 'x', city: 'y' })).toBe(false);
    expect(d.booking).toBeNull();
  });
});
