import type { Channel, ConfirmChannel } from 'amqplib';
import { EXCHANGES, MESSAGE_TYPES } from '@group2/contracts';

export const TOPOLOGY = {
  publishExchange: EXCHANGES.events,
  placesExchange: EXCHANGES.places,
  bookingCancelledQueue: 'event-service.booking-cancelled',
  deadLetterExchange: 'event-service.dlx',
  bookingCancelledDlq: 'event-service.booking-cancelled.dlq',
} as const;

export class Topology {
  /** Idempotently declares every exchange, queue and binding this service uses. */
  static async assert(channel: Channel | ConfirmChannel): Promise<void> {
    await channel.assertExchange(TOPOLOGY.publishExchange, 'topic', { durable: true });
    await channel.assertExchange(TOPOLOGY.placesExchange, 'topic', { durable: true });
    await channel.assertExchange(TOPOLOGY.deadLetterExchange, 'fanout', { durable: true });

    await channel.assertQueue(TOPOLOGY.bookingCancelledDlq, { durable: true });
    await channel.bindQueue(TOPOLOGY.bookingCancelledDlq, TOPOLOGY.deadLetterExchange, '');

    await channel.assertQueue(TOPOLOGY.bookingCancelledQueue, {
      durable: true,
      arguments: { 'x-dead-letter-exchange': TOPOLOGY.deadLetterExchange },
    });
    await channel.bindQueue(
      TOPOLOGY.bookingCancelledQueue,
      TOPOLOGY.placesExchange,
      MESSAGE_TYPES.BookingCancelled,
    );
  }
}
