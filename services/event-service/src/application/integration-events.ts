import { randomUUID } from 'node:crypto';
import {
  eventCancelledMessageSchema,
  eventCompletedMessageSchema,
  eventPlaceChangedMessageSchema,
  eventPostponedMessageSchema,
  eventPublishedMessageSchema,
  eventUpdatedMessageSchema,
} from '@group2/contracts';
import type { EventDomainEvent } from '../domain/domain-events.js';
import type { OutboxMessage } from './ports.js';

const SCHEMA_VERSION = 1;

/**
 * Maps domain events (internal facts) to integration events (the published messages of spec
 * §4.2, schemas in @group2/contracts). Each message is validated against its contract before it
 * reaches the outbox, so a message that consumers could not read is never stored.
 */
export class IntegrationEventMapper {
  constructor(
    private readonly newId: () => string = randomUUID,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  toOutboxMessages(events: readonly EventDomainEvent[]): OutboxMessage[] {
    return events.map((event) => this.toOutboxMessage(event));
  }

  private toOutboxMessage(event: EventDomainEvent): OutboxMessage {
    const occurredAt = this.clock();
    const header = {
      messageId: this.newId(),
      type: event.type,
      occurredAt: occurredAt.toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };
    return {
      messageId: header.messageId,
      type: event.type,
      routingKey: event.type,
      payload: IntegrationEventMapper.message(header, event),
      occurredAt,
    };
  }

  private static message(header: object, e: EventDomainEvent): unknown {
    const iso = (d: Date) => d.toISOString();
    switch (e.type) {
      case 'EventPublished':
        return eventPublishedMessageSchema.parse({
          ...header,
          payload: {
            eventId: e.eventId,
            promoterId: e.promoterId,
            title: e.title,
            category: e.category,
            minAge: e.minAge,
            maxTickets: e.maxTickets,
            placeId: e.placeId,
            reservationId: e.reservationId,
            startDateTime: iso(e.startDateTime),
            endDateTime: iso(e.endDateTime),
          },
        });
      case 'EventPostponed':
        return eventPostponedMessageSchema.parse({
          ...header,
          payload: {
            eventId: e.eventId,
            reservationId: e.reservationId,
            previousStartDateTime: iso(e.previousStartDateTime),
            previousEndDateTime: iso(e.previousEndDateTime),
            newStartDateTime: iso(e.newStartDateTime),
            newEndDateTime: iso(e.newEndDateTime),
          },
        });
      case 'EventPlaceChanged':
        return eventPlaceChangedMessageSchema.parse({
          ...header,
          payload: {
            eventId: e.eventId,
            previousPlaceId: e.previousPlaceId,
            newPlaceId: e.newPlaceId,
            newReservationId: e.newReservationId,
            placeName: e.placeName,
            city: e.city,
            maxTickets: e.maxTickets,
          },
        });
      case 'EventUpdated':
        return eventUpdatedMessageSchema.parse({
          ...header,
          payload: { eventId: e.eventId, title: e.title, maxTickets: e.maxTickets },
        });
      case 'EventCancelled':
        return eventCancelledMessageSchema.parse({
          ...header,
          payload: { eventId: e.eventId, reason: e.reason, reservationId: e.reservationId },
        });
      case 'EventCompleted':
        return eventCompletedMessageSchema.parse({
          ...header,
          payload: { eventId: e.eventId, placeId: e.placeId, completedAt: iso(e.completedAt) },
        });
      default: {
        const unreachable: never = e;
        throw new Error(`Unmapped domain event ${JSON.stringify(unreachable)}`);
      }
    }
  }
}
