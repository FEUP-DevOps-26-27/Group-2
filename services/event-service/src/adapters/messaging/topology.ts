import type { Channel, ConfirmChannel } from 'amqplib';
import { EXCHANGES, MESSAGE_TYPES } from '@group2/contracts';

/**
 * Names fixed by Group 4's shared broker, the same locally and on AWS: our queues start with
 * `g2.`, and dead letters go through their `g2.dlx` (direct) with the queue name as routing key.
 */
export const TOPOLOGY = {
  publishExchange: EXCHANGES.events,
  placesExchange: EXCHANGES.places,
  deadLetterExchange: 'g2.dlx',
  bookingCancelledQueue: 'g2.event-service.booking-cancelled',
  bookingCancelledDlq: 'g2.event-service.booking-cancelled.dlq',
} as const;

export type TopologyNames = { readonly [K in keyof typeof TOPOLOGY]: string };

export class Topology {
  /**
   * Verifies that the exchanges we use exist (Group 4 creates them; we never declare them) and
   * idempotently declares our own queues and bindings. A missing exchange is reported by name.
   */
  static async assert(
    channel: Channel | ConfirmChannel,
    names: TopologyNames = TOPOLOGY,
  ): Promise<void> {
    for (const exchange of [
      names.publishExchange,
      names.placesExchange,
      names.deadLetterExchange,
    ]) {
      await Topology.checkExchange(channel, exchange);
    }

    await channel.assertQueue(names.bookingCancelledDlq, { durable: true });
    await channel.bindQueue(
      names.bookingCancelledDlq,
      names.deadLetterExchange,
      names.bookingCancelledQueue,
    );

    await channel.assertQueue(names.bookingCancelledQueue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': names.deadLetterExchange,
        'x-dead-letter-routing-key': names.bookingCancelledQueue,
      },
    });
    await channel.bindQueue(
      names.bookingCancelledQueue,
      names.placesExchange,
      MESSAGE_TYPES.BookingCancelled,
    );
  }

  private static async checkExchange(
    channel: Channel | ConfirmChannel,
    exchange: string,
  ): Promise<void> {
    try {
      await channel.checkExchange(exchange);
    } catch (error) {
      if ((error as { code?: number }).code === 404) {
        throw new Error(`exchange "${exchange}" missing on broker`, { cause: error });
      }
      throw error;
    }
  }
}
