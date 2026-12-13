import { describe, expect, it } from 'vitest';
import {
  bookingCancelledMessageSchema,
  eventCancelledMessageSchema,
  eventCompletedMessageSchema,
  eventPlaceChangedMessageSchema,
  eventPostponedMessageSchema,
  eventPublishedMessageSchema,
  eventUpdatedMessageSchema,
  EXCHANGES,
  MESSAGE_TYPES,
  SERVICE_NAMES,
} from '../src/index.js';

const header = (type: string) => ({
  messageId: '3f2b8c1e-5d4a-4b6e-9a1c-7e2d9f0a1b2c',
  type,
  occurredAt: '2026-12-05T10:00:00Z',
  schemaVersion: 1,
});
const t1 = '2027-01-10T20:00:00Z';
const t2 = '2027-01-10T23:00:00Z';

const cases = [
  {
    name: 'EventPublished',
    schema: eventPublishedMessageSchema,
    payload: {
      eventId: 'e1',
      promoterId: 'u1',
      title: 'Concert',
      category: 'MUSIC',
      minAge: null,
      maxTickets: 100,
      placeId: 'v1',
      reservationId: 'b1',
      startDateTime: t1,
      endDateTime: t2,
    },
    required: 'reservationId',
  },
  {
    name: 'EventPostponed',
    schema: eventPostponedMessageSchema,
    payload: {
      eventId: 'e1',
      reservationId: 'b2',
      previousStartDateTime: t1,
      previousEndDateTime: t2,
      newStartDateTime: t1,
      newEndDateTime: t2,
    },
    required: 'newStartDateTime',
  },
  {
    name: 'EventPlaceChanged',
    schema: eventPlaceChangedMessageSchema,
    payload: {
      eventId: 'e1',
      previousPlaceId: null,
      newPlaceId: 'v2',
      newReservationId: 'b3',
      placeName: 'Coliseu',
      city: 'Porto',
      maxTickets: 50,
    },
    required: 'newPlaceId',
  },
  {
    name: 'EventUpdated',
    schema: eventUpdatedMessageSchema,
    payload: { eventId: 'e1', title: 'Concert (new date)', maxTickets: 80 },
    required: 'maxTickets',
  },
  {
    name: 'EventCancelled',
    schema: eventCancelledMessageSchema,
    payload: { eventId: 'e1', reason: 'VENUE_CANCELLED', reservationId: null },
    required: 'reason',
  },
  {
    name: 'EventCompleted',
    schema: eventCompletedMessageSchema,
    payload: { eventId: 'e1', placeId: 'p1', completedAt: t2 },
    required: 'completedAt',
  },
  {
    name: 'BookingCancelled',
    schema: bookingCancelledMessageSchema,
    payload: {
      bookingId: 'b1',
      eventId: 'e1',
      promoterId: 'u1',
      venueId: 'v1',
      cancelledBy: 'venue-manager',
      reason: 'maintenance',
    },
    required: 'bookingId',
  },
] as const;

describe.each(cases)('$name message', ({ name, schema, payload, required }) => {
  it('parses a valid message', () => {
    const msg = { ...header(name), payload };
    expect(schema.parse(msg)).toEqual(msg);
  });

  it('rejects another type', () => {
    expect(schema.safeParse({ ...header('Other'), payload }).success).toBe(false);
  });

  it('rejects a missing payload field', () => {
    const { [required]: _dropped, ...rest } = payload as Record<string, unknown>;
    expect(schema.safeParse({ ...header(name), payload: rest }).success).toBe(false);
  });
});

describe('BookingCancelled without a reason', () => {
  it('parses when reason is left out', () => {
    const msg = {
      ...header('BookingCancelled'),
      payload: {
        bookingId: 'b1',
        eventId: 'e1',
        promoterId: 'u1',
        venueId: 'v1',
        cancelledBy: 'venue-manager',
      },
    };
    expect(bookingCancelledMessageSchema.parse(msg)).toEqual(msg);
  });
});

describe('messaging constants', () => {
  it('routing key equals the message type, exchanges and service names match the spec', () => {
    expect(MESSAGE_TYPES.EventCancelled).toBe('EventCancelled');
    expect(EXCHANGES).toEqual({ events: 'events', places: 'places' });
    expect(SERVICE_NAMES).toEqual({ events: 'events', tickets: 'tickets', reviews: 'reviews' });
  });

  it('rejects an unknown category and a non-positive maxTickets', () => {
    const base = { ...header('EventPublished'), payload: cases[0].payload };
    const bad = (p: object) =>
      eventPublishedMessageSchema.safeParse({ ...base, payload: { ...base.payload, ...p } })
        .success;
    expect(bad({ category: 'CIRCUS' })).toBe(false);
    expect(bad({ maxTickets: 0 })).toBe(false);
  });
});
