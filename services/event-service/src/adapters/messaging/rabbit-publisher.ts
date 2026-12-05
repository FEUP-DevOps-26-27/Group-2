import type { RabbitConnection } from './rabbit-connection.js';
import { TOPOLOGY } from './topology.js';

export interface PublishableMessage {
  messageId: string;
  type: string;
  routingKey: string;
  body: unknown;
}

export interface MessagePublisher {
  publish(message: PublishableMessage): Promise<void>;
}

export class RabbitPublisher implements MessagePublisher {
  constructor(private readonly connection: RabbitConnection) {}

  /** Resolves once the broker has confirmed the message; rejects on nack or channel error. */
  async publish(message: PublishableMessage): Promise<void> {
    const channel = this.connection.publishChannel();
    const content = Buffer.from(JSON.stringify(message.body));
    await new Promise<void>((resolve, reject) => {
      channel.publish(
        TOPOLOGY.publishExchange,
        message.routingKey,
        content,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: message.messageId,
          type: message.type,
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  }
}
