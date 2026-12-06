import type { Channel, ConsumeMessage } from 'amqplib';
import { bookingCancelledMessageSchema } from '@group2/contracts';
import type {
  BookingCancelledInput,
  HandleBookingCancelledResult,
} from '../../application/commands/handle-booking-cancelled.js';
import type { ServiceMetrics } from '../observability/metrics.js';
import type { Logger } from '../../shared/logger.js';
import { MessageTracing } from '../observability/tracing.js';
import type { RabbitConnection } from './rabbit-connection.js';
import { TOPOLOGY } from './topology.js';

export interface BookingCancelledHandler {
  execute(input: BookingCancelledInput): Promise<unknown>;
}

/**
 * Consumes BookingCancelled from the `places` exchange. A message that does not match the contract
 * is dead-lettered at once; a handler failure is requeued once and dead-lettered if it fails again,
 * so a persistent failure never becomes a hot loop. The handler is idempotent (by message id), so
 * the at-least-once delivery of the broker is safe.
 */
export class BookingCancelledConsumer {
  static readonly PREFETCH = 10;
  /** Every outcome counted in `messages_consumed_total`: the handler's results plus the two failures. */
  static readonly OUTCOMES = [
    'ignored',
    'place-released',
    'cancelled',
    'duplicate',
    'unknown-booking',
    'invalid',
    'failed',
  ] as const satisfies readonly (HandleBookingCancelledResult | 'invalid' | 'failed')[];

  constructor(
    private readonly connection: RabbitConnection,
    private readonly handler: BookingCancelledHandler,
    private readonly logger: Logger,
    private readonly metrics?: ServiceMetrics,
  ) {
    metrics?.initConsumed(TOPOLOGY.bookingCancelledQueue, BookingCancelledConsumer.OUTCOMES);
  }

  register(): void {
    this.connection.onConnected(async ({ consume }) => {
      await consume.prefetch(BookingCancelledConsumer.PREFETCH);
      await consume.consume(TOPOLOGY.bookingCancelledQueue, (msg) => {
        if (msg) void this.onMessage(consume, msg);
      });
    });
  }

  private async onMessage(channel: Channel, msg: ConsumeMessage): Promise<void> {
    try {
      await MessageTracing.consumeSpan(
        msg.properties.headers,
        'BookingCancelled',
        msg.properties.messageId as string | undefined,
        () => this.process(channel, msg),
      );
    } catch (error) {
      // ack/nack throw only when the channel is already closed; the broker redelivers.
      this.logger.warn({ err: error }, 'could not settle BookingCancelled delivery');
    }
  }

  private recordOutcome(outcome: string): void {
    this.metrics?.recordConsumed(TOPOLOGY.bookingCancelledQueue, outcome);
  }

  private async process(channel: Channel, msg: ConsumeMessage): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(msg.content.toString());
    } catch {
      this.logger.warn('BookingCancelled body is not valid JSON, dead-lettering');
      channel.nack(msg, false, false);
      this.recordOutcome('invalid');
      return;
    }
    const parsed = bookingCancelledMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.logger.warn(
        { issues: parsed.error.issues },
        'BookingCancelled does not match the contract, dead-lettering',
      );
      channel.nack(msg, false, false);
      this.recordOutcome('invalid');
      return;
    }

    const { messageId, payload } = parsed.data;
    MessageTracing.setMessageId(messageId);
    let result: unknown;
    try {
      result = await this.handler.execute({
        messageId,
        bookingId: payload.bookingId,
        cancelledBy: payload.cancelledBy,
      });
    } catch (error) {
      const requeue = !msg.fields.redelivered;
      this.logger.error(
        { err: error, messageId, bookingId: payload.bookingId, requeue },
        'BookingCancelled handler failed',
      );
      channel.nack(msg, false, requeue);
      MessageTracing.markFailed('BookingCancelled handler failed');
      this.recordOutcome('failed');
      return;
    }
    channel.ack(msg);
    this.recordOutcome(typeof result === 'string' ? result : 'handled');
    this.logger.info(
      { messageId, bookingId: payload.bookingId, result },
      'BookingCancelled handled',
    );
  }
}
