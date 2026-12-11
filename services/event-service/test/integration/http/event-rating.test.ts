import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMockApp } from '@group2/mocks';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ResilientHttpClient } from '../../../src/adapters/clients/http-client.js';
import { HttpReviewsClient } from '../../../src/adapters/clients/reviews-client.js';
import { createApp } from '../../../src/adapters/http/app.js';
import {
  eventsRouteDefinitions,
  eventsRoutes,
} from '../../../src/adapters/http/routes/events.routes.js';
import { BookPlace } from '../../../src/application/commands/book-place.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { GetEventRating } from '../../../src/application/queries/get-event-rating.js';
import { RequestPlaces } from '../../../src/application/queries/request-places.js';
import { createLogger } from '../../../src/shared/logger.js';
import { asUser, testVerifier } from '../../support/auth.js';
import { anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';

const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
const CLIENT = await asUser('user-1', ['client']);

describe('GET /events/:eventId/rating against the mocks app', () => {
  let server: Server;
  let origin: string;
  let completedId: string;
  let publishedId: string;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    server = createMockApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    const completed = anEvent({ status: 'COMPLETED' });
    const published = anEvent({ status: 'PUBLISHED' });
    completedId = completed.eventId;
    publishedId = published.eventId;
    const store = new InMemoryEvents(completed, published);
    const places = new FakePlaces();
    const reviews = new HttpReviewsClient(
      new ResilientHttpClient({
        dependency: 'reviews',
        baseUrl: `${origin}/reviews`,
        timeoutMs: 300,
        logger,
      }),
    );
    app = createApp({
      logger,
      documentedRoutes: eventsRouteDefinitions,
      verifier: testVerifier,
      routes: eventsRoutes({
        requestPlaces: new RequestPlaces(store, places),
        bookPlace: new BookPlace(
          store,
          store.unitOfWork(),
          new IntegrationEventMapper(),
          places,
          new BookingFlow(places, new SilentLogger()),
        ),
        getEventRating: new GetEventRating(store, reviews),
      }),
    });
  });

  afterEach(async () => {
    await fetch(`${origin}/__mock/faults/reviews`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'ok' }),
    });
  });

  it('returns the rating and optional reviews from Reviews for a COMPLETED event', async () => {
    const summary = await request(app).get(`/events/${completedId}/rating`).set(CLIENT);
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({ averageRating: 4.2, reviewCount: 2 });

    const withReviews = await request(app)
      .get(`/events/${completedId}/rating?includeReviews=true`)
      .set(CLIENT);
    expect(withReviews.status).toBe(200);
    expect(withReviews.body.averageRating).toBe(4.2);
    expect(withReviews.body.reviewCount).toBe(2);
    expect(withReviews.body.reviews).toHaveLength(2);
  });

  it('returns {} for a non-COMPLETED event even when Reviews is failing', async () => {
    await fetch(`${origin}/__mock/faults/reviews`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'fail' }),
    });
    const res = await request(app).get(`/events/${publishedId}/rating`).set(CLIENT);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it('returns 503 when Reviews fails for a COMPLETED event', async () => {
    await fetch(`${origin}/__mock/faults/reviews`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'fail' }),
    });
    const res = await request(app).get(`/events/${completedId}/rating`).set(CLIENT);
    expect(res.status).toBe(503);
    expect(res.body.type).toBe('urn:group2:problem:dependency-unavailable');
  });
});
