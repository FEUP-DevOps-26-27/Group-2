import type { RabbitConnection } from './rabbit-connection.js';
import { TOPOLOGY } from './topology.js';

export interface PublishableMessage {
  messageId: string;
  type: string;
  routingKey: string;
  body: unknown;
  /** Extra AMQP headers, e.g. the W3C `traceparent`. */
  headers?: Record<string, string>;
}

export interface MessagePublisher {
  publish(message: PublishableMessage): Promise<void>;
}

export class RabbitPublisher implements MessagePublisher {
  static readonly CONFIRM_TIMEOUT_MS = 5_000;

  constructor(
    private readonly connection: RabbitConnection,
    private readonly confirmTimeoutMs: number = RabbitPublisher.CONFIRM_TIMEOUT_MS,
  ) {}

  /** Resolves once the broker has confirmed the message; rejects on nack, channel error or confirm timeout. */
  async publish(message: PublishableMessage): Promise<void> {
    const channel = this.connection.publishChannel();
    const content = Buffer.from(JSON.stringify(message.body));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`broker confirm timed out after ${this.confirmTimeoutMs} ms`)),
        this.confirmTimeoutMs,
      );
      channel.publish(
        TOPOLOGY.publishExchange,
        message.routingKey,
        content,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: message.messageId,
          type: message.type,
          headers: message.headers,
        },
        (error) => {
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        },
      );
    });
  }
}
