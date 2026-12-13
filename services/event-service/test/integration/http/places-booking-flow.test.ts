import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMockApp } from '@group2/mocks';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpReviewsClient } from '../../../src/adapters/clients/reviews-client.js';
import { HttpPlacesClient } from '../../../src/adapters/clients/places-client.js';
import { ResilientHttpClient } from '../../../src/adapters/clients/http-client.js';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { createApp } from '../../../src/adapters/http/app.js';
import {
  eventsRouteDefinitions,
  eventsRoutes,
} from '../../../src/adapters/http/routes/events.routes.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { BookPlace } from '../../../src/application/commands/book-place.js';
import { CancelEvent } from '../../../src/application/commands/cancel-event.js';
import { ConcurrencyConflictError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import type { TransactionContext, UnitOfWork } from '../../../src/application/ports.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import { FindEvents } from '../../../src/application/queries/find-events.js';
import { GetEventRating } from '../../../src/application/queries/get-event-rating.js';
import { GetEventDetails } from '../../../src/application/queries/get-event-details.js';
import { ListMyEvents } from '../../../src/application/queries/list-my-events.js';
import { RequestPlaces } from '../../../src/application/queries/request-places.js';
import { asUser, testVerifier } from '../../support/auth.js';
import { createLogger } from '../../../src/shared/logger.js';
import { aDraft, anEvent } from '../../support/events.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';

// The two endpoints over HTTP: real use cases, real Postgres, real Places client and breaker
// against a fresh in-process mocks app per test (the mocks keep bookings in memory).
const PORTO_500 = '11111111-1111-4111-8111-111111111111';
const LISBON_2000 = '22222222-2222-4222-8222-222222222222';
const PORTO_50 = '33333333-3333-4333-8333-333333333333';
const UNKNOWN_VENUE = '99999999-0000-4000-8000-000000000000';
const OWNER = 'promoter-1';
const asOwner = await asUser(OWNER);
const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
const CLIENT_TIMEOUT_MS = 300;

/** Fails the first `failures` runs before touching the database, then delegates. */
class FlakyUnitOfWork implements UnitOfWork {
  failures = 0;
  runs = 0;
  constructor(
    private readonly inner: UnitOfWork,
    private readonly error: () => Error,
  ) {}
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    this.runs++;
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(this.error());
    }
    return this.inner.run(work);
  }
}

interface MockBooking {
  id: string;
  eventId: string;
  venueId: string;
}

describeDb('requestPlaces and bookPlace over HTTP (Postgres + mocks app)', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  let server: Server;
  let origin: string;
  let http: ResilientHttpClient;
  let unitOfWork: FlakyUnitOfWork;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    await truncateAll(prisma);
    server = createMockApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    http = new ResilientHttpClient({
      dependency: 'places',
      baseUrl: `${origin}/places`,
      timeoutMs: CLIENT_TIMEOUT_MS,
      logger,
      breaker: {
        errorThresholdPercentage: 50,
        volumeThreshold: 3,
        resetTimeoutMs: 60_000,
        rollingCountTimeoutMs: 60_000,
      },
    });
    const places = new HttpPlacesClient(http);
    const reviews = new HttpReviewsClient(
      new ResilientHttpClient({
        dependency: 'reviews',
        baseUrl: `${origin}/reviews`,
        timeoutMs: 300,
        logger,
      }),
    );
    const refresh = new PlaceCopyRefresh(
      places,
      new PrismaUnitOfWork(prisma),
      { recordFallback: () => {} },
      logger,
    );
    unitOfWork = new FlakyUnitOfWork(
      new PrismaUnitOfWork(prisma),
      () => new ConcurrencyConflictError('Event', 'x'),
    );
    app = createApp({
      logger,
      documentedRoutes: eventsRouteDefinitions,
      verifier: testVerifier,
      routes: eventsRoutes({
        findEvents: new FindEvents(repository),
        getEventRating: new GetEventRating(repository, reviews),
        getEventDetails: new GetEventDetails(repository, refresh),
        listMyEvents: new ListMyEvents(repository, refresh),
        requestPlaces: new RequestPlaces(repository, places),
        bookPlace: new BookPlace(
          repository,
          unitOfWork,
          new IntegrationEventMapper(),
          places,
          new BookingFlow(places, logger),
        ),
        cancelEvent: new CancelEvent(unitOfWork, new IntegrationEventMapper()),
      }),
    });
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const seedDraft = async (overrides: Parameters<typeof aDraft>[0] = {}) => {
    const draft = aDraft(overrides);
    await repository.add(draft);
    return draft.eventId;
  };

  const setFault = (mode: 'ok' | 'fail' | 'slow', delayMs?: number) =>
    fetch(`${origin}/__mock/faults/places`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode, delayMs }),
    });

  const mockBookings = async (eventId: string): Promise<MockBooking[]> =>
    (await (await fetch(`${origin}/places/bookings?eventId=${eventId}`)).json()) as MockBooking[];

  const mockBook = (eventId: string, venueId: string) =>
    fetch(`${origin}/places/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventId,
        promoterId: 'someone-else',
        venueId,
        firstDay: '2027-01-10',
        lastDay: '2027-01-10',
      }),
    });

  const dbRow = (eventId: string) => prisma.event.findUniqueOrThrow({ where: { eventId } });
  const getPlaces = (eventId: string, query = '') =>
    request(app).get(`/events/${eventId}/places${query}`).set(asOwner);
  const putPlace = (eventId: string, placeId: string, headers: Record<string, string> = asOwner) =>
    request(app).put(`/events/${eventId}/place`).set(headers).send({ placeId });

  function expectProblem(res: request.Response, status: number, typeCode?: string): void {
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.status).toBe(status);
    if (typeCode !== undefined) expect(res.body.type).toBe(`urn:group2:problem:${typeCode}`);
  }

  describe('correct flows', () => {
    it('requestPlaces lists venues that fit, with rating; city and capacity narrow it', async () => {
      const id = await seedDraft({ maxTickets: 100 });
      const all = await getPlaces(id);
      expect(all.status).toBe(200);
      expect(all.body).toEqual([
        { placeId: PORTO_500, name: 'Coliseu do Porto', city: 'Porto', capacity: 500, rating: 4.5 },
        { placeId: LISBON_2000, name: 'Altice Arena', city: 'Lisbon', capacity: 2000, rating: 4.1 },
      ]);

      const porto = await getPlaces(id, '?city=Porto');
      expect(porto.body.map((p: { placeId: string }) => p.placeId)).toEqual([PORTO_500]);

      const small = await seedDraft({ maxTickets: 10 });
      const withSmall = await getPlaces(small);
      const smallVenue = withSmall.body.find((p: { placeId: string }) => p.placeId === PORTO_50);
      expect(smallVenue).toMatchObject({ name: 'Hard Club', rating: null });

      const large = await seedDraft({ maxTickets: 1000 });
      const onlyBig = await getPlaces(large);
      expect(onlyBig.body.map((p: { placeId: string }) => p.placeId)).toEqual([LISBON_2000]);
    });

    it('bookPlace books the venue: 200, stored on the event and held by Places', async () => {
      const id = await seedDraft();
      const res = await putPlace(id, PORTO_500);
      expect(res.status).toBe(200);
      const row = await dbRow(id);
      expect(res.body).toEqual({
        eventId: id,
        placeId: PORTO_500,
        reservationId: row.reservationId,
        placeName: 'Coliseu do Porto',
        city: 'Porto',
      });
      expect(row).toMatchObject({
        placeId: PORTO_500,
        placeName: 'Coliseu do Porto',
        city: 'Porto',
      });
      expect(row.reservationId).not.toBeNull();
      const held = await mockBookings(id);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ id: row.reservationId, venueId: PORTO_500 });
    });

    it('bookPlace on an already booked DRAFT rebooks: new reservation, old one gone at Places', async () => {
      const id = await seedDraft();
      await putPlace(id, PORTO_500);
      const first = await dbRow(id);

      const res = await putPlace(id, LISBON_2000);
      expect(res.status).toBe(200);
      const row = await dbRow(id);
      expect(row.placeId).toBe(LISBON_2000);
      expect(row.reservationId).not.toBe(first.reservationId);
      expect(res.body.reservationId).toBe(row.reservationId);
      const held = await mockBookings(id);
      expect(held.map((b) => b.id)).toEqual([row.reservationId]);
      expect(held[0]?.venueId).toBe(LISBON_2000);
    });
  });

  describe('caller and event rules', () => {
    it('401 without a token on both endpoints', async () => {
      const id = await seedDraft();
      expectProblem(await request(app).get(`/events/${id}/places`), 401);
      expectProblem(await putPlace(id, PORTO_500, {}), 401);
    });

    it('403 for another user on both endpoints; nothing booked', async () => {
      const id = await seedDraft();
      const other = await asUser('someone-else');
      expectProblem(await request(app).get(`/events/${id}/places`).set(other), 403);
      expectProblem(await putPlace(id, PORTO_500, other), 403);
      expect(await mockBookings(id)).toHaveLength(0);
    });

    it('404 for an unknown event on both endpoints', async () => {
      const id = randomUUID();
      expectProblem(await getPlaces(id), 404);
      expectProblem(await putPlace(id, PORTO_500), 404);
    });

    it('409 when the event is not a DRAFT; nothing booked', async () => {
      const published = anEvent({ promoterId: OWNER });
      await repository.add(published);
      expectProblem(await getPlaces(published.eventId), 409);
      expectProblem(await putPlace(published.eventId, PORTO_500), 409);
      expect(await mockBookings(published.eventId)).toHaveLength(0);
    });
  });

  describe('Places refusals', () => {
    it('409 when capacity is below maxTickets, and no booking is created at Places', async () => {
      const id = await seedDraft({ maxTickets: 100 });
      const res = await putPlace(id, PORTO_50);
      expectProblem(res, 409);
      expect(await mockBookings(id)).toHaveLength(0);
      expect((await dbRow(id)).placeId).toBeNull();
    });

    it('422 for an unknown venue', async () => {
      const id = await seedDraft();
      const res = await putPlace(id, UNKNOWN_VENUE);
      expectProblem(res, 422, 'unknown-venue');
      expect((await dbRow(id)).placeId).toBeNull();
    });

    it('409 days-taken when another event holds the venue; the event stays without place', async () => {
      const other = randomUUID();
      expect((await mockBook(other, PORTO_500)).status).toBe(201);
      const id = await seedDraft();
      const res = await putPlace(id, PORTO_500);
      expectProblem(res, 409, 'days-taken');
      const row = await dbRow(id);
      expect(row.placeId).toBeNull();
      expect(row.reservationId).toBeNull();
      expect(await mockBookings(id)).toHaveLength(0);
    });
  });

  describe('Places failing', () => {
    afterEach(async () => {
      await setFault('ok');
    });

    it('fail mode: 503 on both endpoints and nothing is saved', async () => {
      const id = await seedDraft();
      await setFault('fail');
      expectProblem(await getPlaces(id), 503, 'dependency-unavailable');
      expectProblem(await putPlace(id, PORTO_500), 503, 'dependency-unavailable');
      const row = await dbRow(id);
      expect(row.placeId).toBeNull();
      expect(row.version).toBe(0);
    });

    it('slow mode beyond the client timeout: 503 on both endpoints', async () => {
      const id = await seedDraft();
      await setFault('slow', 2_000);
      const started = Date.now();
      expectProblem(await getPlaces(id), 503, 'dependency-unavailable');
      expectProblem(await putPlace(id, PORTO_500), 503, 'dependency-unavailable');
      expect(Date.now() - started).toBeLessThan(1_800);
      expect((await dbRow(id)).placeId).toBeNull();
    });

    it('the breaker opens after repeated failures and then fails fast even after Places recovers', async () => {
      const id = await seedDraft();
      await setFault('fail');
      for (let i = 0; i < 4; i++) expectProblem(await getPlaces(id), 503);
      expect(http.state).toBe('open');

      await setFault('ok'); // Places is healthy again, but the circuit stays open
      const started = Date.now();
      const requests = await getPlaces(id);
      const booking = await putPlace(id, PORTO_500);
      expect(Date.now() - started).toBeLessThan(CLIENT_TIMEOUT_MS);
      expectProblem(requests, 503, 'dependency-unavailable');
      expectProblem(booking, 503, 'dependency-unavailable');
      expect(await mockBookings(id)).toHaveLength(0);
      expect((await dbRow(id)).placeId).toBeNull();
    });
  });

  describe('save failures after Places accepted', () => {
    it('first booking: the save fails, the event has no place and the booking is cancelled at Places', async () => {
      const id = await seedDraft();
      unitOfWork.failures = 1;
      const res = await putPlace(id, PORTO_500);
      expectProblem(res, 409, 'concurrency-conflict');
      expect(unitOfWork.runs).toBe(1);
      const row = await dbRow(id);
      expect(row.placeId).toBeNull();
      expect(row.reservationId).toBeNull();
      expect(await mockBookings(id)).toHaveLength(0); // DELETE /bookings/{id} happened
      // and the venue is free again for another event
      expect((await mockBook(randomUUID(), PORTO_500)).status).toBe(201);
    });

    it('rebooking: the save fails once then succeeds; 200 and the new booking is kept', async () => {
      const id = await seedDraft();
      await putPlace(id, PORTO_500);

      unitOfWork.failures = 1;
      const res = await putPlace(id, LISBON_2000);
      expect(res.status).toBe(200);
      const row = await dbRow(id);
      expect(row.placeId).toBe(LISBON_2000);
      const held = await mockBookings(id);
      expect(held.map((b) => b.id)).toEqual([row.reservationId]);
    });

    it('rebooking: the save keeps failing; error, and the booking is NOT cancelled at Places', async () => {
      const id = await seedDraft();
      await putPlace(id, PORTO_500);

      unitOfWork.failures = 10;
      const res = await putPlace(id, LISBON_2000);
      expectProblem(res, 409, 'concurrency-conflict');
      unitOfWork.failures = 0;
      // Places already replaced the old booking: the event still points at the old one, but the
      // new booking is not cancelled (never cancel after a Rebooking).
      const held = await mockBookings(id);
      expect(held).toHaveLength(1);
      expect(held[0]?.venueId).toBe(LISBON_2000);
      expect((await dbRow(id)).placeId).toBe(PORTO_500);
    });
  });
});
