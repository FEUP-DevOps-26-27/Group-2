import { createPrismaClient, databaseReadinessCheck } from '../adapters/db/prisma-client.js';
import { PrismaEventRepository } from '../adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../adapters/db/prisma-unit-of-work.js';
import { createApp } from '../adapters/http/app.js';
import { BookingCancelledConsumer } from '../adapters/messaging/booking-cancelled-consumer.js';
import { OutboxRelay } from '../adapters/messaging/outbox-relay.js';
import { RabbitConnection } from '../adapters/messaging/rabbit-connection.js';
import { RabbitPublisher } from '../adapters/messaging/rabbit-publisher.js';
import { ServiceMetrics } from '../adapters/observability/metrics.js';
import { IntervalJob } from '../adapters/scheduling/interval-job.js';
import { CompleteEndedEvents } from '../application/commands/complete-ended-events.js';
import { CompleteEvent } from '../application/commands/complete-event.js';
import { HandleBookingCancelled } from '../application/commands/handle-booking-cancelled.js';
import { IntegrationEventMapper } from '../application/integration-events.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';
import { shutdownTelemetry } from './telemetry.js';

// Composition root of the worker (ADR 0003): the outbox relay, the "Event Ends" job and the
// BookingCancelled consumer. Run exactly one replica.
const RELAY_INTERVAL_MS = 1_000;
const EVENT_ENDS_INTERVAL_MS = 60_000;

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });

const prisma = createPrismaClient(config.DATABASE_URL);
const events = new PrismaEventRepository(prisma);
const unitOfWork = new PrismaUnitOfWork(prisma);
const integrationEvents = new IntegrationEventMapper();

const metrics = new ServiceMetrics();
metrics.trackOutboxBacklog(() => prisma.outboxMessage.count({ where: { publishedAt: null } }));

const connection = new RabbitConnection(config.BROKER_URL, logger);
const relay = new OutboxRelay(
  prisma,
  new RabbitPublisher(connection),
  logger,
  () => new Date(),
  metrics,
);
const relayJob = new IntervalJob(
  'outbox-relay',
  RELAY_INTERVAL_MS,
  () => relay.relayOnce(),
  logger,
);

const completeEvent = new CompleteEvent(unitOfWork, integrationEvents);
const completeEnded = new CompleteEndedEvents(events, completeEvent, logger);
const eventEndsJob = new IntervalJob(
  'event-ends',
  EVENT_ENDS_INTERVAL_MS,
  () => completeEnded.run(new Date()),
  logger,
);

const consumer = new BookingCancelledConsumer(
  connection,
  new HandleBookingCancelled(unitOfWork, integrationEvents),
  logger,
  metrics,
);

// Order matters: register the consumer before the first connection, so that connection runs its
// handler. start() does not block; while the broker is down the relay only records failed attempts.
consumer.register();
connection.start();
relayJob.start();
eventEndsJob.start();

// Container healthcheck (readiness: database and broker up) and Prometheus scrape (/metrics).
const app = createApp({
  logger,
  metrics,
  readinessChecks: [databaseReadinessCheck(prisma), connection.readinessCheck()],
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'event-service worker listening');
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'worker shutting down');
  const timer = setTimeout(() => {
    logger.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  timer.unref();
  void (async () => {
    let failed = false;
    try {
      await Promise.all([relayJob.stop(), eventEndsJob.stop()]);
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await connection.close();
      await prisma.$disconnect();
      await shutdownTelemetry();
    } catch (err) {
      failed = true;
      logger.error({ err }, 'error while shutting down');
    }
    process.exit(failed ? 1 : 0);
  })();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
