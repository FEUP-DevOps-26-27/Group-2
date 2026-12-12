import { randomUUID } from 'node:crypto';
import { connect, type Channel, type ChannelModel } from 'amqplib';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import {
  BookingCancelledConsumer,
  type BookingCancelledHandler,
} from '../../../src/adapters/messaging/booking-cancelled-consumer.js';
import { ServiceMetrics } from '../../../src/adapters/observability/metrics.js';
import { RabbitConnection } from '../../../src/adapters/messaging/rabbit-connection.js';
import { TOPOLOGY } from '../../../src/adapters/messaging/topology.js';
import { HandleBookingCancelled } from '../../../src/application/commands/handle-booking-cancelled.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { describeBroker } from '../../support/broker.js';
import { testPrisma, truncateAll } from '../../support/db.js';
import { anEvent } from '../../support/events.js';
import { installTestTracing } from '../../support/tracing.js';

const exporter = installTestTracing();

const logger = pino({ level: 'silent' });

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function validMessage(bookingId: string, messageId = randomUUID(), cancelledBy = 'places') {
  return {
    messageId,
    type: 'BookingCancelled',
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
    payload: {
      bookingId,
      eventId: randomUUID(),
      promoterId: 'promoter-1',
      venueId: 'venue-1',
      cancelledBy,
      reason: 'venue closed',
    },
  };
}

const connections: RabbitConnection[] = [];
let raw: ChannelModel | undefined;
let admin: ChannelModel | undefined;
// `channel` plays Group 5 (publishes into `places`); `adminChannel` inspects and purges queues.
let channel: Channel;
let adminChannel: Channel;

async function startConsumer(
  handler: BookingCancelledHandler,
  metrics?: ServiceMetrics,
): Promise<void> {
  const connection = new RabbitConnection(inject('brokerUrl'), logger, {
    initialMs: 50,
    maxMs: 200,
  });
  connections.push(connection);
  new BookingCancelledConsumer(connection, handler, logger, metrics).register();
  connection.start();
  await waitFor(() => connection.isConnected(), 15_000);
}

const send = (body: unknown, headers?: Record<string, string>) =>
  channel.publish(
    TOPOLOGY.placesExchange,
    'BookingCancelled',
    Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    { persistent: true, headers },
  );

const count = async (queue: string) => (await adminChannel.checkQueue(queue)).messageCount;

describeBroker('BookingCancelledConsumer', () => {
  beforeEach(async () => {
    raw = await connect(inject('brokerG5Url'));
    channel = await raw.createChannel();
    admin = await connect(inject('brokerAdminUrl'));
    adminChannel = await admin.createChannel();
    // The queues exist only once a connection has asserted the topology.
    const setup = new RabbitConnection(inject('brokerUrl'), logger, { initialMs: 50, maxMs: 200 });
    connections.push(setup);
    setup.start();
    await waitFor(() => setup.isConnected(), 15_000);
    await setup.close();
    await adminChannel.purgeQueue(TOPOLOGY.bookingCancelledQueue);
    await adminChannel.purgeQueue(TOPOLOGY.bookingCancelledDlq);
    await truncateAll(testPrisma());
  });

  afterEach(async () => {
    await Promise.all(connections.splice(0).map((c) => c.close()));
    await raw?.close().catch(() => undefined);
    raw = undefined;
    await admin?.close().catch(() => undefined);
    admin = undefined;
  });

  it('valid message runs the handler and is acked', async () => {
    const inputs: unknown[] = [];
    await startConsumer({
      execute: async (input) => {
        inputs.push(input);
      },
    });
    const message = validMessage('b1');

    send(message);

    await waitFor(() => inputs.length === 1);
    expect(inputs).toEqual([
      { messageId: message.messageId, bookingId: 'b1', cancelledBy: 'places' },
    ]);
    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledQueue)) === 0);
    expect(await count(TOPOLOGY.bookingCancelledQueue)).toBe(0);
    expect(await count(TOPOLOGY.bookingCancelledDlq)).toBe(0);
  });

  it('invalid message goes to the DLQ', async () => {
    let calls = 0;
    await startConsumer({
      execute: async () => {
        calls += 1;
      },
    });

    send({ type: 'BookingCancelled' });
    send('not json');

    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledDlq)) === 2);
    expect(calls).toBe(0);
    expect(await count(TOPOLOGY.bookingCancelledQueue)).toBe(0);
  });

  it('dead-letters through g2.dlx with the queue name as routing key', async () => {
    await startConsumer({ execute: async () => undefined });

    send('not json');

    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledDlq)) === 1);
    const message = await adminChannel.get(TOPOLOGY.bookingCancelledDlq, { noAck: true });
    expect(message).not.toBe(false);
    if (message === false) return;
    expect(message.fields.exchange).toBe('g2.dlx');
    expect(message.fields.routingKey).toBe('g2.event-service.booking-cancelled');
  });

  it('handler failure: requeued once, then dead-lettered', async () => {
    let calls = 0;
    await startConsumer({
      execute: async () => {
        calls += 1;
        throw new Error('database unavailable');
      },
    });

    send(validMessage('b1'));

    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledDlq)) === 1);
    expect(calls).toBe(2);
    expect(await count(TOPOLOGY.bookingCancelledQueue)).toBe(0);
  });

  it('duplicate delivery acts once', async () => {
    const prisma = testPrisma();
    const event = anEvent({ reservationId: 'b1' });
    await new PrismaEventRepository(prisma).add(event);
    let handled = 0;
    const real = new HandleBookingCancelled(
      new PrismaUnitOfWork(prisma),
      new IntegrationEventMapper(),
    );
    await startConsumer({
      execute: async (input) => {
        const result = await real.execute(input);
        handled += 1;
        return result;
      },
    });
    const message = validMessage('b1');

    send(message);
    send(message);

    await waitFor(() => handled === 2);
    expect((await new PrismaEventRepository(prisma).findById(event.eventId))?.status).toBe(
      'CANCELLED',
    );
    expect(await prisma.outboxMessage.count({ where: { type: 'EventCancelled' } })).toBe(1);
    expect(await prisma.processedMessage.count()).toBe(1);
  });

  it('counts outcomes', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });
    const seen = new Set<string>();
    await startConsumer(
      {
        execute: async (input) => {
          const duplicate = seen.has(input.messageId);
          seen.add(input.messageId);
          return duplicate ? 'duplicate' : 'cancelled';
        },
      },
      metrics,
    );
    const message = validMessage('b1');

    send(message);
    await waitFor(async () => (await metrics.render()).body.includes('outcome="cancelled"} 1'));
    send(message);
    send({ type: 'BookingCancelled' });

    const queue = `queue="${TOPOLOGY.bookingCancelledQueue}"`;
    await waitFor(async () => (await metrics.render()).body.includes('outcome="invalid"} 1'));
    await waitFor(async () => (await metrics.render()).body.includes('outcome="duplicate"} 1'));
    const { body } = await metrics.render();
    expect(body).toContain(`messages_consumed_total{${queue},outcome="cancelled"} 1`);
    expect(body).toContain(`messages_consumed_total{${queue},outcome="duplicate"} 1`);
    expect(body).toContain(`messages_consumed_total{${queue},outcome="invalid"} 1`);
  });

  it('counts a handler failure per attempt', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });
    await startConsumer(
      {
        execute: async () => {
          throw new Error('database unavailable');
        },
      },
      metrics,
    );

    send(validMessage('b1'));

    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledDlq)) === 1);
    expect((await metrics.render()).body).toContain(
      `messages_consumed_total{queue="${TOPOLOGY.bookingCancelledQueue}",outcome="failed"} 2`,
    );
  });

  it('a handler failure marks the consumer span as an error', async () => {
    exporter.reset();
    const messageId = randomUUID();
    await startConsumer({
      execute: async () => {
        throw new Error('database unavailable');
      },
    });

    send(validMessage('b1', messageId));

    await waitFor(async () => (await count(TOPOLOGY.bookingCancelledDlq)) === 1);
    await waitFor(() => exporter.getFinishedSpans().length >= 2);
    const spans = exporter.getFinishedSpans().filter((s) => s.name === 'BookingCancelled process');
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['messaging.message.id']).toBe(messageId);
    }
  });

  it("the handler runs inside a span continuing the message's trace", async () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const seen: (string | undefined)[] = [];
    await startConsumer({
      execute: async () => {
        seen.push(trace.getActiveSpan()?.spanContext().traceId);
      },
    });

    send(validMessage('b1'), { traceparent: `00-${traceId}-b7ad6b7169203331-01` });

    await waitFor(() => seen.length === 1);
    expect(seen).toEqual([traceId]);
  });

  it('a malformed traceparent does not stop the message from being handled', async () => {
    let calls = 0;
    await startConsumer({
      execute: async () => {
        calls += 1;
      },
    });

    send(validMessage('b1'), { traceparent: 'garbage' });

    await waitFor(() => calls === 1);
    expect(await count(TOPOLOGY.bookingCancelledDlq)).toBe(0);
  });
});
