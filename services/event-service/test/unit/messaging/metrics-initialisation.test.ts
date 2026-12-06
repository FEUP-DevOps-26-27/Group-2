import { describe, expect, it } from 'vitest';
import { BookingCancelledConsumer } from '../../../src/adapters/messaging/booking-cancelled-consumer.js';
import type { RabbitConnection } from '../../../src/adapters/messaging/rabbit-connection.js';
import { OutboxRelay } from '../../../src/adapters/messaging/outbox-relay.js';
import { TOPOLOGY } from '../../../src/adapters/messaging/topology.js';
import { ServiceMetrics } from '../../../src/adapters/observability/metrics.js';
import type { PrismaClient } from '../../../src/generated/prisma/client.js';
import { createLogger } from '../../../src/shared/logger.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

describe('messaging metrics start at zero', () => {
  it('the outbox relay publishes both outcomes', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });
    new OutboxRelay(
      {} as PrismaClient,
      { publish: () => Promise.resolve() },
      logger,
      undefined,
      metrics,
    );
    const { body } = await metrics.render();
    expect(body).toContain('outbox_publish_total{outcome="published"} 0');
    expect(body).toContain('outbox_publish_total{outcome="failed"} 0');
  });

  it('the BookingCancelled consumer publishes every outcome', async () => {
    const metrics = new ServiceMetrics({ collectDefaults: false });
    new BookingCancelledConsumer(
      {} as RabbitConnection,
      { execute: () => Promise.resolve('cancelled') },
      logger,
      metrics,
    );
    const { body } = await metrics.render();
    for (const outcome of [
      'ignored',
      'place-released',
      'cancelled',
      'duplicate',
      'unknown-booking',
      'invalid',
      'failed',
    ]) {
      expect(body).toContain(
        `messages_consumed_total{queue="${TOPOLOGY.bookingCancelledQueue}",outcome="${outcome}"} 0`,
      );
    }
  });
});
