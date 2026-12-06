import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';

const EXCHANGE = 'places';
const ROUTING_KEY = 'BookingCancelled';

export interface CancellationPublisher {
  publish(message: object): Promise<void>;
}

/** Publishes `BookingCancelled` on the `places` topic exchange, as Group 5 would. Connects lazily. */
export class AmqpCancellationPublisher implements CancellationPublisher {
  private session: Promise<{ model: ChannelModel; channel: ConfirmChannel }> | undefined;

  constructor(private readonly brokerUrl: string) {}

  async publish(message: object): Promise<void> {
    const { channel } = await this.open();
    const content = Buffer.from(JSON.stringify(message));
    await new Promise<void>((resolve, reject) => {
      channel.publish(
        EXCHANGE,
        ROUTING_KEY,
        content,
        { persistent: true, contentType: 'application/json', type: ROUTING_KEY },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    if (session) await (await session).model.close().catch(() => undefined);
  }

  private open() {
    this.session ??= this.connectOnce().catch((error: unknown) => {
      // Let the next publish retry instead of caching a failed connection.
      this.session = undefined;
      throw error;
    });
    return this.session;
  }

  private async connectOnce() {
    const model = await connect(this.brokerUrl);
    const drop = () => {
      this.session = undefined;
    };
    model.on('error', drop);
    model.on('close', drop);
    const channel = await model.createConfirmChannel();
    await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
    return { model, channel };
  }
}
