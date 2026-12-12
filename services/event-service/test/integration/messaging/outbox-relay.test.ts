import { randomUUID } from 'node:crypto';
import { connect, type ConsumeMessage } from 'amqplib';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { eventPublishedMessageSchema } from '@group2/contracts';
import { createPrismaClient } from '../../../src/adapters/db/prisma-client.js';
import { ServiceMetrics } from '../../../src/adapters/observability/metrics.js';
import { OutboxRelay } from '../../../src/adapters/messaging/outbox-relay.js';
import {
  BrokerUnavailableError,
  RabbitConnection,
} from '../../../src/adapters/messaging/rabbit-connection.js';
import {
  RabbitPublisher,
  type MessagePublisher,
  type PublishableMessage,
} from '../../../src/adapters/messaging/rabbit-publisher.js';
import { trace } from '@opentelemetry/api';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { describeBroker } from '../../support/broker.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { installTestTracing } from '../../support/tracing.js';

installTestTracing();

const logger = pino({ level: 'silent' });
const T = new Date('2026-12-05T12:00:00.000Z');
const at = (offsetMs: number) => new Date(T.getTime() + offsetMs);

class FakePublisher implements MessagePublisher {
  readonly seen: string[] = [];
  constructor(
    readonly failing = new Set<string>(),
    private readonly delayMs = 0,
  ) {}

  async publish(message: PublishableMessage): Promise<void> {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    this.seen.push(message.messageId);
    if (this.failing.has(message.messageId)) throw new Error(`cannot publish ${message.messageId}`);
  }
}

const ids = {
  m1: '00000000-0000-4000-8000-000000000001',
  m2: '00000000-0000-4000-8000-000000000002',
  m3: '00000000-0000-4000-8000-000000000003',
};

async function insertRow(
  id: string,
  occurredAt: Date,
  extra: { publishedAt?: Date; attempts?: number; payload?: unknown } = {},
): Promise<void> {
  await testPrisma().outboxMessage.create({
    data: {
      id,
      type: 'EventPublished',
      routingKey: 'EventPublished',
      payload: (extra.payload ?? { messageId: id }) as object,
      occurredAt,
      publishedAt: extra.publishedAt ?? null,
      attempts: extra.attempts ?? 0,
    },
  });
}

const row = (id: string) => testPrisma().outboxMessage.findUniqueOrThrow({ where: { id } });

describeDb('OutboxRelay', () => {
  beforeEach(() => truncateAll(testPrisma()));

  it('publishes pending rows in occurred_at order and marks them published', async () => {
    await insertRow(ids.m3, at(3));
    await insertRow(ids.m1, at(1));
    await insertRow(ids.m2, at(2));
    const publisher = new FakePublisher();

    const result = await new OutboxRelay(testPrisma(), publisher, logger, () => T).relayOnce();

    expect(result).toEqual({ published: 3, failed: 0 });
    expect(publisher.seen).toEqual([ids.m1, ids.m2, ids.m3]);
    for (const id of Object.values(ids)) expect((await row(id)).publishedAt).toEqual(T);
  });

  it('skips rows already published', async () => {
    await insertRow(ids.m1, at(1), { publishedAt: at(5) });
    await insertRow(ids.m2, at(2));
    const publisher = new FakePublisher();

    const result = await new OutboxRelay(testPrisma(), publisher, logger, () => T).relayOnce();

    expect(result).toEqual({ published: 1, failed: 0 });
    expect(publisher.seen).toEqual([ids.m2]);
  });

  it('broker unavailable pauses the batch without recording attempts', async () => {
    await insertRow(ids.m1, at(1));
    await insertRow(ids.m2, at(2));
    await insertRow(ids.m3, at(3));
    let calls = 0;
    const publisher: MessagePublisher = {
      publish: async () => {
        calls += 1;
        throw new BrokerUnavailableError();
      },
    };

    const result = await new OutboxRelay(testPrisma(), publisher, logger, () => T).relayOnce();

    expect(result).toEqual({ published: 0, failed: 0 });
    expect(calls).toBe(1);
    for (const id of Object.values(ids)) {
      const r = await row(id);
      expect(r.attempts).toBe(0);
      expect(r.nextAttemptAt).toBeNull();
      expect(r.publishedAt).toBeNull();
    }
  });

  it('failed publish is retried after backoff', async () => {
    await insertRow(ids.m1, at(1));
    await insertRow(ids.m2, at(2));
    await insertRow(ids.m3, at(3));
    const publisher = new FakePublisher(new Set([ids.m2]));
    let now = T;
    const relay = new OutboxRelay(testPrisma(), publisher, logger, () => now);

    expect(await relay.relayOnce()).toEqual({ published: 2, failed: 1 });
    const failed = await row(ids.m2);
    expect(failed.attempts).toBe(1);
    expect(failed.lastError).toContain('cannot publish');
    expect(failed.nextAttemptAt).toEqual(at(OutboxRelay.BASE_BACKOFF_MS));
    expect(failed.publishedAt).toBeNull();

    publisher.seen.length = 0;
    expect(await relay.relayOnce()).toEqual({ published: 0, failed: 0 });
    expect(publisher.seen).toEqual([]);

    now = at(OutboxRelay.BASE_BACKOFF_MS);
    publisher.failing.clear();
    expect(await relay.relayOnce()).toEqual({ published: 1, failed: 0 });
    expect(publisher.seen).toEqual([ids.m2]);
    expect((await row(ids.m2)).publishedAt).toEqual(now);
  });

  it('retries a due row with the same messageId at T + backoff', async () => {
    await insertRow(ids.m2, at(2));
    const publisher = new FakePublisher(new Set([ids.m2]));
    let now = T;
    const relay = new OutboxRelay(testPrisma(), publisher, logger, () => now);
    await relay.relayOnce();
    now = at(OutboxRelay.BASE_BACKOFF_MS);
    await relay.relayOnce();

    expect(publisher.seen).toEqual([ids.m2, ids.m2]);
    const failed = await row(ids.m2);
    expect(failed.attempts).toBe(2);
    expect(failed.nextAttemptAt).toEqual(at(OutboxRelay.BASE_BACKOFF_MS * 3));
  });

  it('backoff is capped at MAX_BACKOFF_MS', async () => {
    await insertRow(ids.m1, at(1), { attempts: 10 });
    const publisher = new FakePublisher(new Set([ids.m1]));

    await new OutboxRelay(testPrisma(), publisher, logger, () => T).relayOnce();

    const failed = await row(ids.m1);
    expect(failed.attempts).toBe(11);
    expect(failed.nextAttemptAt).toEqual(at(OutboxRelay.MAX_BACKOFF_MS));
  });

  it('two relays do not publish the same row twice', async () => {
    const all = Array.from({ length: 20 }, () => randomUUID());
    for (const [i, id] of all.entries()) await insertRow(id, at(i));
    const publisher = new FakePublisher(new Set(), 20);
    const secondPrisma = createPrismaClient(inject('databaseUrl'));
    try {
      const a = new OutboxRelay(testPrisma(), publisher, logger, () => T);
      const b = new OutboxRelay(secondPrisma, publisher, logger, () => T);

      const [ra, rb] = await Promise.all([a.relayOnce(), b.relayOnce()]);

      expect(ra.published + rb.published).toBe(20);
      expect(publisher.seen).toHaveLength(20);
      expect(new Set(publisher.seen).size).toBe(20);
    } finally {
      await secondPrisma.$disconnect();
    }
  });

  it('counts published and failed publishes', async () => {
    await insertRow(ids.m1, at(1));
    await insertRow(ids.m2, at(2));
    await insertRow(ids.m3, at(3));
    const metrics = new ServiceMetrics({ collectDefaults: false });
    const publisher = new FakePublisher(new Set([ids.m2]));

    await new OutboxRelay(testPrisma(), publisher, logger, () => T, metrics).relayOnce();

    const { body } = await metrics.render();
    expect(body).toContain('outbox_publish_total{outcome="published"} 2');
    expect(body).toContain('outbox_publish_total{outcome="failed"} 1');
  });

  it('backlog gauge reads pending rows', async () => {
    await insertRow(ids.m1, at(1));
    await insertRow(ids.m2, at(2));
    await insertRow(ids.m3, at(3));
    await insertRow('00000000-0000-4000-8000-000000000004', at(4), { publishedAt: at(5) });
    const metrics = new ServiceMetrics({ collectDefaults: false });

    metrics.trackOutboxBacklog(() =>
      testPrisma().outboxMessage.count({ where: { publishedAt: null } }),
    );

    expect((await metrics.render()).body).toContain('outbox_pending_messages 3');
  });
});

const connections: RabbitConnection[] = [];
afterEach(async () => {
  await Promise.all(connections.splice(0).map((c) => c.close()));
});

async function startedConnection(): Promise<RabbitConnection> {
  const connection = new RabbitConnection(inject('brokerUrl'), logger, {
    initialMs: 50,
    maxMs: 200,
  });
  connections.push(connection);
  connection.start();
  const deadline = Date.now() + 15_000;
  while (!connection.isConnected()) {
    if (Date.now() > deadline) throw new Error('broker connection timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return connection;
}

async function waitForReceived(received: ConsumeMessage[]): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (received.length < 1) {
    if (Date.now() > deadline) throw new Error('message not received');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describeBroker('OutboxRelay with RabbitMQ', () => {
  beforeEach(() => truncateAll(testPrisma()));

  it('end to end with RabbitMQ', async () => {
    const connection = new RabbitConnection(inject('brokerUrl'), logger, {
      initialMs: 50,
      maxMs: 200,
    });
    connections.push(connection);
    connection.start();
    const deadline = Date.now() + 15_000;
    while (!connection.isConnected()) {
      if (Date.now() > deadline) throw new Error('broker connection timed out');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const raw = await connect(inject('brokerUrl'));
    try {
      const channel = await raw.createChannel();
      const queue = `g2.test.${randomUUID()}`;
      await channel.assertQueue(queue, { autoDelete: true });
      await channel.bindQueue(queue, 'events', 'EventPublished');
      const received: ConsumeMessage[] = [];
      await channel.consume(queue, (m) => m && received.push(m), { noAck: true });

      const messageId = randomUUID();
      await insertRow(messageId, T, {
        payload: {
          messageId,
          type: 'EventPublished',
          occurredAt: T.toISOString(),
          schemaVersion: 1,
          payload: {
            eventId: randomUUID(),
            promoterId: 'promoter-1',
            title: 'Concert',
            category: 'MUSIC',
            minAge: null,
            maxTickets: 100,
            placeId: 'venue-1',
            reservationId: randomUUID(),
            startDateTime: '2027-01-10T20:00:00.000Z',
            endDateTime: '2027-01-10T23:00:00.000Z',
          },
        },
      });

      const result = await new OutboxRelay(
        testPrisma(),
        new RabbitPublisher(connection),
        logger,
        () => T,
      ).relayOnce();
      expect(result).toEqual({ published: 1, failed: 0 });

      const waitUntil = Date.now() + 15_000;
      while (received.length < 1) {
        if (Date.now() > waitUntil) throw new Error('message not received');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const parsed = eventPublishedMessageSchema.parse(JSON.parse(received[0]!.content.toString()));
      expect(parsed.messageId).toBe(messageId);
      expect(received[0]!.properties.messageId).toBe(messageId);
    } finally {
      await raw.close().catch(() => undefined);
    }
  });

  it('the published message continues the trace of the request that wrote the row', async () => {
    const connection = await startedConnection();
    const raw = await connect(inject('brokerUrl'));
    try {
      const channel = await raw.createChannel();
      const queue = `g2.test.${randomUUID()}`;
      await channel.assertQueue(queue, { autoDelete: true });
      await channel.bindQueue(queue, 'events', 'EventPublished');
      const received: ConsumeMessage[] = [];
      await channel.consume(queue, (m) => m && received.push(m), { noAck: true });

      const messageId = randomUUID();
      let traceId = '';
      await trace.getTracer('test').startActiveSpan('request', async (span) => {
        traceId = span.spanContext().traceId;
        await new PrismaUnitOfWork(testPrisma()).run((tx) =>
          tx.outbox.add([
            {
              messageId,
              type: 'EventPublished',
              routingKey: 'EventPublished',
              payload: { messageId },
              occurredAt: T,
            },
          ]),
        );
        span.end();
      });

      await new OutboxRelay(
        testPrisma(),
        new RabbitPublisher(connection),
        logger,
        () => T,
      ).relayOnce();

      await waitForReceived(received);
      expect(String(received[0]!.properties.headers?.traceparent)).toContain(traceId);
    } finally {
      await raw.close().catch(() => undefined);
    }
  });

  it('relays a row without trace context', async () => {
    const connection = await startedConnection();
    const raw = await connect(inject('brokerUrl'));
    try {
      const channel = await raw.createChannel();
      const queue = `g2.test.${randomUUID()}`;
      await channel.assertQueue(queue, { autoDelete: true });
      await channel.bindQueue(queue, 'events', 'EventPublished');
      const received: ConsumeMessage[] = [];
      await channel.consume(queue, (m) => m && received.push(m), { noAck: true });

      const messageId = randomUUID();
      await new PrismaUnitOfWork(testPrisma()).run((tx) =>
        tx.outbox.add([
          {
            messageId,
            type: 'EventPublished',
            routingKey: 'EventPublished',
            payload: { messageId },
            occurredAt: T,
          },
        ]),
      );
      const stored = await testPrisma().$queryRaw<{ trace_context: unknown }[]>`
        SELECT trace_context FROM outbox WHERE id = ${messageId}::uuid`;
      expect(stored[0]?.trace_context).toBeNull();

      await new OutboxRelay(
        testPrisma(),
        new RabbitPublisher(connection),
        logger,
        () => T,
      ).relayOnce();

      await waitForReceived(received);
      expect(received[0]!.properties.headers?.traceparent).toBeUndefined();
      expect((await row(messageId)).publishedAt).toEqual(T);
    } finally {
      await raw.close().catch(() => undefined);
    }
  });
});
