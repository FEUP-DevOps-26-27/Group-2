import type { Server } from 'node:http';
import { createJwtVerifier } from '@group2/auth';
import { createPrismaClient, databaseReadinessCheck } from '../adapters/db/prisma-client.js';
import { PrismaEventRepository } from '../adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../adapters/db/prisma-unit-of-work.js';
import { HttpPlacesClient } from '../adapters/clients/places-client.js';
import { HttpPromoterClient } from '../adapters/clients/promoter-client.js';
import { HttpReviewsClient } from '../adapters/clients/reviews-client.js';
import { HttpTicketsClient } from '../adapters/clients/tickets-client.js';
import { ResilientHttpClient } from '../adapters/clients/http-client.js';
import { createApp } from '../adapters/http/app.js';
import { eventsRoutes } from '../adapters/http/routes/events.routes.js';
import type { BoundRoute } from '../adapters/http/route.js';
import { ServiceMetrics } from '../adapters/observability/metrics.js';
import { BookPlace } from '../application/commands/book-place.js';
import { CreateEvent } from '../application/commands/create-event.js';
import { CancelEvent } from '../application/commands/cancel-event.js';
import { DeleteEvent } from '../application/commands/delete-event.js';
import { PublishEvent } from '../application/commands/publish-event.js';
import { PostponeEvent } from '../application/commands/postpone-event.js';
import { UpdateEvent } from '../application/commands/update-event.js';
import { BookingFlow } from '../application/booking-flow.js';
import { IntegrationEventMapper } from '../application/integration-events.js';
import { FindEvents } from '../application/queries/find-events.js';
import { GetEventDetails } from '../application/queries/get-event-details.js';
import { ListMyEvents } from '../application/queries/list-my-events.js';
import { GetEventRating } from '../application/queries/get-event-rating.js';
import { GetReviewEligibility } from '../application/queries/get-review-eligibility.js';
import { RequestPlaces } from '../application/queries/request-places.js';
import { PlaceCopyRefresh } from '../application/place-copy-refresh.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../shared/logger.js';
import { shutdownTelemetry } from './telemetry.js';

// Composition root: builds the adapters, hands them to the use cases, mounts the routers.

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });

const metrics = new ServiceMetrics();
metrics.initFallback('places', PlaceCopyRefresh.FALLBACK);
const prisma = createPrismaClient(config.DATABASE_URL);
const events = new PrismaEventRepository(prisma); // queries (reads outside a transaction)
const unitOfWork = new PrismaUnitOfWork(prisma); // commands (event + outbox in one transaction)
const integrationEvents = new IntegrationEventMapper();

// One resilient transport (timeout + circuit breaker) per dependency, then its client.
const promoters = new HttpPromoterClient(
  new ResilientHttpClient({
    dependency: 'promoter-service',
    baseUrl: config.PROMOTER_SERVICE_URL,
    timeoutMs: HttpPromoterClient.TIMEOUT_MS,
    logger,
    metrics,
  }),
);
const places = new HttpPlacesClient(
  new ResilientHttpClient({
    dependency: 'places',
    baseUrl: config.PLACES_API_URL,
    timeoutMs: HttpPlacesClient.TIMEOUT_MS,
    logger,
    metrics,
  }),
);
const tickets = new HttpTicketsClient(
  new ResilientHttpClient({
    dependency: 'tickets',
    baseUrl: config.TICKETS_API_URL,
    timeoutMs: HttpTicketsClient.TIMEOUT_MS,
    logger,
    metrics,
    forwardAuthorization: true,
  }),
);
const reviews = new HttpReviewsClient(
  new ResilientHttpClient({
    dependency: 'reviews',
    baseUrl: config.REVIEWS_API_URL,
    timeoutMs: HttpReviewsClient.TIMEOUT_MS,
    logger,
    metrics,
  }),
);
const bookingFlow = new BookingFlow(places, logger);
const placeCopyRefresh = new PlaceCopyRefresh(places, unitOfWork, metrics, logger);

// Feature routes: bind each documented definition (adapters/http/routes/) to its use case, e.g.
//   routes: [
//     bind(createEventRoute, (input, res) => createEvent.execute(...)),
//     bind(bookPlaceRoute, (input, res) => bookPlace.execute(...)),
//     ...
//   ]
// with createEvent = new CreateEvent(unitOfWork, integrationEvents),
//      bookPlace = new BookPlace(events, unitOfWork, integrationEvents, places, bookingFlow),
//      getEventDetails = new GetEventDetails(events, tickets, reviews, placeCopyRefresh), ...
const findEvents = new FindEvents(events);
const getEventRating = new GetEventRating(events, reviews);
const getEventDetails = new GetEventDetails(events, placeCopyRefresh);
const listMyEvents = new ListMyEvents(events, placeCopyRefresh);
const createEvent = new CreateEvent(promoters, unitOfWork);
const requestPlaces = new RequestPlaces(events, places);
const getReviewEligibility = new GetReviewEligibility(events);
const bookPlace = new BookPlace(events, unitOfWork, integrationEvents, places, bookingFlow);
const cancelEvent = new CancelEvent(unitOfWork, integrationEvents);
const deleteEvent = new DeleteEvent(events, unitOfWork, places);
const publishEvent = new PublishEvent(events, unitOfWork, integrationEvents, places);
const postponeEvent = new PostponeEvent(events, unitOfWork, integrationEvents, bookingFlow);
const updateEvent = new UpdateEvent(
  events,
  unitOfWork,
  integrationEvents,
  places,
  tickets,
  bookingFlow,
);
const routes: BoundRoute[] = [
  ...eventsRoutes({
    getReviewEligibility,
    findEvents,
    getEventRating,
    getEventDetails,
    listMyEvents,
    createEvent,
    requestPlaces,
    bookPlace,
    cancelEvent,
    deleteEvent,
    publishEvent,
    postponeEvent,
    updateEvent,
  }),
];

const verifier = createJwtVerifier({ issuer: config.JWT_ISSUER, jwksUrl: config.JWT_JWKS_URL });

// Two listeners, one app each (ADR 0010): the public one takes bearer tokens only; the internal one
// (private Docker network, not published) also takes X-Service-Name and serves the service-only routes.
const appDeps = {
  logger,
  // Only the database: a dependency that is down is answered with 503 per request (breaker), and
  // must not take the whole API (and the other Group 5-free endpoints) out of rotation.
  readinessChecks: [databaseReadinessCheck(prisma)],
  routes,
  metrics,
  verifier,
  exposeErrors: config.NODE_ENV !== 'production',
};

const publicServer = createApp({ ...appDeps, listener: 'public' }).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'event-service api listening');
});
const internalServer = createApp({ ...appDeps, listener: 'internal' }).listen(
  config.INTERNAL_PORT,
  () => {
    logger.info({ port: config.INTERNAL_PORT }, 'event-service internal api listening');
  },
);

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  const timer = setTimeout(() => {
    logger.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  timer.unref();
  void Promise.all([closeServer(publicServer), closeServer(internalServer)])
    .then(
      () => false,
      () => true,
    )
    .then(async (failed) => {
      try {
        await prisma.$disconnect();
      } catch (disconnectError) {
        logger.error({ err: disconnectError }, 'error while disconnecting the database');
      }
      await shutdownTelemetry();
      process.exit(failed ? 1 : 0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
