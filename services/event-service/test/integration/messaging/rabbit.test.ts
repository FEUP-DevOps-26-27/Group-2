import { randomUUID } from 'node:crypto';
import { connect, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { afterEach, expect, inject, it } from 'vitest';
import {
  BrokerUnavailableError,
  RabbitConnection,
} from '../../../src/adapters/messaging/rabbit-connection.js';
import { TOPOLOGY } from '../../../src/adapters/messaging/topology.js';
import { RabbitPublisher } from '../../../src/adapters/messaging/rabbit-publisher.js';
import { createLogger } from '../../../src/shared/logger.js';
import { describeBroker } from '../../support/broker.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
const RETRY = { initialMs: 50, maxMs: 200 };

const connections: RabbitConnection[] = [];
const rawConnections: ChannelModel[] = [];

function track(connection: RabbitConnection): RabbitConnection {
  connections.push(connection);
  return connection;
}

async function rawConnect(): Promise<ChannelModel> {
  const raw = await connect(inject('brokerUrl'));
  rawConnections.push(raw);
  return raw;
}

async function waitFor(condition: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

afterEach(async () => {
  await Promise.all(connections.splice(0).map((c) => c.close()));
  await Promise.all(rawConnections.splice(0).map((c) => c.close().catch(() => undefined)));
});

describeBroker('RabbitMQ connection and publisher', () => {
  it('creates its queues on a broker with G4 permissions', async () => {
    const connection = track(new RabbitConnection(inject('brokerUrl'), logger, RETRY));
    connection.start();
    await waitFor(() => connection.isConnected());

    const raw = await rawConnect();
    const channel = await raw.createChannel();
    await channel.checkExchange('events');
    await channel.checkExchange('places');
    await channel.checkExchange('g2.dlx');
    await channel.checkQueue('g2.event-service.booking-cancelled');
    await channel.checkQueue('g2.event-service.booking-cancelled.dlq');
  });

  it("cannot declare other groups' exchanges as g2-events", async () => {
    const raw = await rawConnect();
    const channel = await raw.createChannel();
    // The broker also closes the channel with an 'error' event; the rejection is what we assert.
    channel.on('error', () => undefined);
    await expect(channel.assertExchange('places', 'topic', { durable: true })).rejects.toThrow(
      /ACCESS_REFUSED/,
    );
  });

  it('keeps retrying, without throwing, when an exchange is missing', async () => {
    const warnings: string[] = [];
    const spy = {
      ...logger,
      warn: (...args: unknown[]) => {
        warnings.push(
          args.map((a) => (a instanceof Error ? a.message : JSON.stringify(a))).join(' '),
        );
      },
    } as unknown as typeof logger;
    const connection = track(
      new RabbitConnection(inject('brokerUrl'), spy, RETRY, {
        ...TOPOLOGY,
        placesExchange: 'g2.missing',
      }),
    );

    connection.start();
    await new Promise((resolve) => setTimeout(resolve, 1_000));

    expect(connection.isConnected()).toBe(false);
    expect(warnings.length).toBeGreaterThan(1);
    expect(warnings.some((w) => w.includes('g2.missing'))).toBe(true);
  });

  it('keeps retrying when the password is wrong', async () => {
    const url = new URL(inject('brokerUrl'));
    url.password = 'wrong-password';
    const connection = track(new RabbitConnection(url.toString(), logger, RETRY));

    expect(() => connection.start()).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1_000));

    expect(connection.isConnected()).toBe(false);
    await expect(connection.readinessCheck().check()).rejects.toBeInstanceOf(
      BrokerUnavailableError,
    );
  });

  it('publishes with confirms to the events exchange', async () => {
    const connection = track(new RabbitConnection(inject('brokerUrl'), logger, RETRY));
    connection.start();
    await waitFor(() => connection.isConnected());

    const raw = await rawConnect();
    const channel = await raw.createChannel();
    const queue = `g2.test.${randomUUID()}`;
    await channel.assertQueue(queue, { autoDelete: true });
    await channel.bindQueue(queue, 'events', '#');
    const received: ConsumeMessage[] = [];
    await channel.consume(queue, (message) => message && received.push(message), { noAck: true });

    await new RabbitPublisher(connection).publish({
      messageId: 'm1',
      type: 'EventPublished',
      routingKey: 'EventPublished',
      body: { a: 1 },
    });

    await waitFor(() => received.length === 1);
    const message = received[0]!;
    expect(JSON.parse(message.content.toString())).toEqual({ a: 1 });
    expect(message.properties.messageId).toBe('m1');
    expect(message.properties.type).toBe('EventPublished');
    expect(message.fields.routingKey).toBe('EventPublished');
    expect(message.properties.deliveryMode).toBe(2);
  });

  it('publish fails fast when not connected', async () => {
    const connection = track(new RabbitConnection('amqp://127.0.0.1:1', logger, RETRY));
    connection.start();

    await expect(
      new RabbitPublisher(connection).publish({
        messageId: 'm1',
        type: 'EventPublished',
        routingKey: 'EventPublished',
        body: {},
      }),
    ).rejects.toBeInstanceOf(BrokerUnavailableError);
    await expect(connection.readinessCheck().check()).rejects.toThrow();
  });

  it('publish rejects when the broker never confirms', async () => {
    const neverConfirms = { publish: () => true };
    const fake = { publishChannel: () => neverConfirms } as unknown as RabbitConnection;
    const started = Date.now();

    await expect(
      new RabbitPublisher(fake, 100).publish({
        messageId: 'm1',
        type: 'EventPublished',
        routingKey: 'EventPublished',
        body: {},
      }),
    ).rejects.toThrow('broker confirm timed out after 100 ms');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('reconnects after the broker connection drops', async () => {
    const connection = track(new RabbitConnection(inject('brokerUrl'), logger, RETRY));
    let connectedCount = 0;
    connection.onConnected(async () => {
      connectedCount += 1;
    });
    connection.start();
    await waitFor(() => connection.isConnected());
    expect(connectedCount).toBe(1);

    await connection.dropForTest();
    expect(connection.isConnected()).toBe(false);
    await waitFor(() => connection.isConnected() && connectedCount === 2);

    await new RabbitPublisher(connection).publish({
      messageId: 'm2',
      type: 'EventPublished',
      routingKey: 'EventPublished',
      body: {},
    });
  });
});
