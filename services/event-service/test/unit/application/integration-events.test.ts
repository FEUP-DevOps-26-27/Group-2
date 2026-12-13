import {
  eventCancelledMessageSchema,
  eventCompletedMessageSchema,
  eventPlaceChangedMessageSchema,
  eventPostponedMessageSchema,
  eventPublishedMessageSchema,
  eventUpdatedMessageSchema,
} from '@group2/contracts';
import { describe, expect, it } from 'vitest';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  EventCancelled,
  EventCompleted,
  EventPlaceChanged,
  EventPostponed,
  EventPublished,
  EventUpdated,
} from '../../../src/domain/domain-events.js';

const ID = '3f2b8c1e-5d4a-4b6e-9a1c-7e2d9f0a1b2c';
const NOW = new Date('2026-12-05T10:00:00Z');
const mapper = new IntegrationEventMapper(
  () => ID,
  () => NOW,
);
const t1 = new Date('2027-01-10T20:00:00Z');
const t2 = new Date('2027-01-10T23:00:00Z');

function single(event: Parameters<IntegrationEventMapper['toOutboxMessages']>[0][number]) {
  const [msg] = mapper.toOutboxMessages([event]);
  return msg!;
}

describe('IntegrationEventMapper', () => {
  it('maps EventUpdated with both current values', () => {
    const msg = single(new EventUpdated({ eventId: 'e1', title: 'Concert', maxTickets: 80 }));
    expect(msg).toMatchObject({ type: 'EventUpdated', routingKey: 'EventUpdated' });
    expect(eventUpdatedMessageSchema.parse(msg.payload)).toMatchObject({
      type: 'EventUpdated',
      payload: { eventId: 'e1', title: 'Concert', maxTickets: 80 },
    });
  });

  it('maps EventPublished with header, routing key and ISO dates', () => {
    const msg = single(
      new EventPublished({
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
      }),
    );
    expect(msg).toMatchObject({
      messageId: ID,
      type: 'EventPublished',
      routingKey: 'EventPublished',
      occurredAt: NOW,
    });
    const parsed = eventPublishedMessageSchema.parse(msg.payload);
    expect(parsed).toMatchObject({
      messageId: ID,
      occurredAt: NOW.toISOString(),
      schemaVersion: 1,
      payload: { eventId: 'e1', startDateTime: t1.toISOString(), minAge: null },
    });
  });

  it('maps EventPostponed', () => {
    const msg = single(
      new EventPostponed({
        eventId: 'e1',
        reservationId: 'b2',
        previousStartDateTime: t1,
        previousEndDateTime: t2,
        newStartDateTime: t1,
        newEndDateTime: t2,
      }),
    );
    expect(eventPostponedMessageSchema.parse(msg.payload).payload.reservationId).toBe('b2');
  });

  it('maps EventPlaceChanged', () => {
    const msg = single(
      new EventPlaceChanged({
        eventId: 'e1',
        previousPlaceId: null,
        newPlaceId: 'v2',
        newReservationId: 'b3',
        placeName: 'Altice',
        city: 'Lisboa',
        maxTickets: 50,
      }),
    );
    expect(eventPlaceChangedMessageSchema.parse(msg.payload).payload).toMatchObject({
      previousPlaceId: null,
      newPlaceId: 'v2',
    });
  });

  it('maps EventCancelled with VENUE_CANCELLED', () => {
    const msg = single(
      new EventCancelled({ eventId: 'e1', reason: 'VENUE_CANCELLED', reservationId: 'b1' }),
    );
    expect(msg.routingKey).toBe('EventCancelled');
    expect(eventCancelledMessageSchema.parse(msg.payload).payload.reason).toBe('VENUE_CANCELLED');
  });

  it('maps EventCompleted with its placeId, using the domain completedAt, not the clock', () => {
    const msg = single(new EventCompleted({ eventId: 'e1', placeId: 'p1', completedAt: t2 }));
    expect(eventCompletedMessageSchema.parse(msg.payload).payload).toEqual({
      eventId: 'e1',
      placeId: 'p1',
      completedAt: t2.toISOString(),
    });
  });

  it('gives each message its own id', () => {
    let n = 0;
    const ids = new IntegrationEventMapper(() => `00000000-0000-4000-8000-00000000000${++n}`)
      .toOutboxMessages([
        new EventCompleted({ eventId: 'e1', placeId: 'p1', completedAt: t2 }),
        new EventCompleted({ eventId: 'e2', placeId: 'p1', completedAt: t2 }),
      ])
      .map((m) => m.messageId);
    expect(new Set(ids).size).toBe(2);
  });

  it('throws when a message would break its contract', () => {
    expect(() =>
      single(new EventCompleted({ eventId: '', placeId: 'p1', completedAt: t2 })),
    ).toThrow();
  });
});
