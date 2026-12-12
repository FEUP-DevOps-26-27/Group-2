import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { eventsRoutes } from '../../../src/adapters/http/routes/events.routes.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { BookPlace } from '../../../src/application/commands/book-place.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import { GetEventDetails } from '../../../src/application/queries/get-event-details.js';
import { ListMyEvents } from '../../../src/application/queries/list-my-events.js';
import { RequestPlaces } from '../../../src/application/queries/request-places.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, InMemoryEvents, SilentLogger } from '../../support/fakes.js';
import { asUser, testVerifier } from '../../support/auth.js';
import { createApp } from '../../../src/adapters/http/app.js';
import { eventsRouteDefinitions } from '../../../src/adapters/http/routes/events.routes.js';

const OWNER = await asUser('promoter-1');
const CLIENT = await asUser('promoter-1', ['client']);
const VENUE_ID = randomUUID();

describe('events routes (getEventDetails, listMyEvents, requestPlaces, bookPlace)', () => {
  const draft = aDraft({ maxTickets: 100 });
  const published = anEvent({ placeId: VENUE_ID, placeName: 'Stored', city: 'Stored City' });
  let places: FakePlaces;
  let store: InMemoryEvents;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    places = new FakePlaces();
    places.venues.set(
      VENUE_ID,
      Venue.of({ placeId: VENUE_ID, name: 'Coliseu', city: 'Porto', capacity: 500 }),
    );
    store = new InMemoryEvents(draft, published);
    const refresh = new PlaceCopyRefresh(
      places,
      store.unitOfWork(),
      { recordFallback: () => {} },
      new SilentLogger(),
    );
    const routes = eventsRoutes({
      getEventDetails: new GetEventDetails(store, refresh),
      listMyEvents: new ListMyEvents(store, refresh),
      requestPlaces: new RequestPlaces(store, places),
      bookPlace: new BookPlace(
        store,
        store.unitOfWork(),
        new IntegrationEventMapper(),
        places,
        new BookingFlow(places, new SilentLogger()),
      ),
    });
    app = createApp({
      logger: pino({ level: 'silent' }),
      routes,
      documentedRoutes: eventsRouteDefinitions,
      verifier: testVerifier,
    });
  });

  describe('GET /events/:eventId/places', () => {
    it('200 with the eligible places; city is passed through', async () => {
      places.offers = [
        { venue: Venue.of({ placeId: 'a', name: 'A', city: 'Porto', capacity: 200 }), rating: 4 },
        { venue: Venue.of({ placeId: 'b', name: 'B', city: 'Porto', capacity: 10 }), rating: 5 },
      ];
      const res = await request(app).get(`/events/${draft.eventId}/places?city=Porto`).set(OWNER);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { placeId: 'a', name: 'A', city: 'Porto', capacity: 200, rating: 4 },
      ]);
      expect(places.searchCalls[0]?.city).toBe('Porto');
    });

    it('401 without a token, 403 for a client, then 200 for a promoter', async () => {
      const url = `/events/${draft.eventId}/places`;
      expect((await request(app).get(url)).status).toBe(401);
      const client = await request(app).get(url).set(CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect((await request(app).get(url).set(OWNER)).status).toBe(200);
    });

    it('400 for an invalid event id', async () => {
      expect((await request(app).get('/events/nope/places').set(OWNER)).status).toBe(400);
    });

    it('403 for another user', async () => {
      const res = await request(app)
        .get(`/events/${draft.eventId}/places`)
        .set(await asUser('someone'));
      expect(res.status).toBe(403);
    });

    it('404 for an unknown event', async () => {
      expect((await request(app).get(`/events/${randomUUID()}/places`).set(OWNER)).status).toBe(
        404,
      );
    });

    it('409 when the event is not a DRAFT', async () => {
      expect(
        (await request(app).get(`/events/${published.eventId}/places`).set(OWNER)).status,
      ).toBe(409);
    });

    it('503 when Places is unavailable', async () => {
      places.failure = new DependencyUnavailableError('places');
      expect((await request(app).get(`/events/${draft.eventId}/places`).set(OWNER)).status).toBe(
        503,
      );
    });
  });

  describe('PUT /events/:eventId/place', () => {
    const put = (eventId: string, body: unknown, headers: Record<string, string> = OWNER) =>
      request(app)
        .put(`/events/${eventId}/place`)
        .set(headers)
        .send(body as object);

    it('200 with the booked place', async () => {
      const res = await put(draft.eventId, { placeId: VENUE_ID });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        eventId: draft.eventId,
        placeId: VENUE_ID,
        reservationId: 'booking-new',
        placeName: 'Coliseu',
        city: 'Porto',
      });
    });

    it('400 for a body that is not a placeId uuid', async () => {
      expect((await put(draft.eventId, { placeId: 'x' })).status).toBe(400);
      expect((await put(draft.eventId, {})).status).toBe(400);
    });

    it('401 without a token, 403 for a client, then 200 for a promoter', async () => {
      const body = { placeId: VENUE_ID };
      expect((await put(draft.eventId, body, {})).status).toBe(401);
      const client = await put(draft.eventId, body, CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect(places.bookCalls).toHaveLength(0);
      expect((await put(draft.eventId, body)).status).toBe(200);
    });

    it('401 for an invalid token, whatever the roles it claims', async () => {
      const res = await put(
        draft.eventId,
        { placeId: VENUE_ID },
        { Authorization: 'Bearer x.y.z' },
      );
      expect(res.status).toBe(401);
      expect(res.body.type).toBe('urn:group2:problem:invalid-token');
    });

    it('403 for another user', async () => {
      expect((await put(draft.eventId, { placeId: VENUE_ID }, await asUser('x'))).status).toBe(403);
    });

    it('404 for an unknown event', async () => {
      expect((await put(randomUUID(), { placeId: VENUE_ID })).status).toBe(404);
    });

    it('409 when not a DRAFT', async () => {
      expect((await put(published.eventId, { placeId: VENUE_ID })).status).toBe(409);
    });

    it('409 when capacity < maxTickets, no booking requested', async () => {
      const small = randomUUID();
      places.venues.set(small, Venue.of({ placeId: small, name: 'S', city: 'C', capacity: 5 }));
      const res = await put(draft.eventId, { placeId: small });
      expect(res.status).toBe(409);
      expect(res.body.type).toBe('urn:group2:problem:capacity-exceeded');
      expect(places.bookCalls).toHaveLength(0);
    });

    it('409 and 422 when Places refuses', async () => {
      places.bookFailure = new PlacesRefusedError('conflict', 'days-taken', 'taken');
      expect((await put(draft.eventId, { placeId: VENUE_ID })).status).toBe(409);
      places.bookFailure = new PlacesRefusedError('unprocessable', 'invalid', 'invalid');
      expect((await put(draft.eventId, { placeId: VENUE_ID })).status).toBe(422);
    });

    it('422 for an unknown venue', async () => {
      expect((await put(draft.eventId, { placeId: randomUUID() })).status).toBe(422);
    });

    it('503 when Places is unavailable', async () => {
      places.bookFailure = new DependencyUnavailableError('places');
      expect((await put(draft.eventId, { placeId: VENUE_ID })).status).toBe(503);
    });
  });

  describe('GET /events/:eventId', () => {
    it('200 for a public PUBLISHED event without calling Places', async () => {
      const res = await request(app).get(`/events/${published.eventId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        eventId: published.eventId,
        status: 'PUBLISHED',
        placeName: 'Stored',
        city: 'Stored City',
      });
      expect(places.getVenueCalls).toHaveLength(0);
    });

    it('200 for owner with refreshed place copy, or stored copy when Places is down', async () => {
      const fresh = await request(app).get(`/events/${published.eventId}`).set(OWNER);
      expect(fresh.status).toBe(200);
      expect(fresh.body.placeName).toBe('Coliseu');
      expect(fresh.body.city).toBe('Porto');

      places.failure = new DependencyUnavailableError('places');
      const fallback = await request(app).get(`/events/${published.eventId}`).set(OWNER);
      expect(fallback.status).toBe(200);
      expect(fallback.body.placeName).toBe('Coliseu');
    });

    it('DRAFT is 200 for owner and 404 for public or another user', async () => {
      expect((await request(app).get(`/events/${draft.eventId}`).set(OWNER)).status).toBe(200);
      expect((await request(app).get(`/events/${draft.eventId}`)).status).toBe(404);
      expect(
        (
          await request(app)
            .get(`/events/${draft.eventId}`)
            .set(await asUser('other'))
        ).status,
      ).toBe(404);
    });

    it('400 for invalid eventId and 404 for unknown event', async () => {
      expect((await request(app).get('/events/nope')).status).toBe(400);
      expect((await request(app).get(`/events/${randomUUID()}`)).status).toBe(404);
    });
  });

  describe('GET /me/events', () => {
    it('401 without token, 403 for client, 200 for promoter with status filter and pagination', async () => {
      expect((await request(app).get('/me/events')).status).toBe(401);
      expect((await request(app).get('/me/events').set(CLIENT)).status).toBe(403);

      const all = await request(app).get('/me/events').set(OWNER);
      expect(all.status).toBe(200);
      expect(all.body.total).toBe(2);

      const drafts = await request(app).get('/me/events?status=DRAFT&page=1&limit=10').set(OWNER);
      expect(drafts.status).toBe(200);
      expect(drafts.body.total).toBe(1);
      expect(drafts.body.items[0].eventId).toBe(draft.eventId);
    });

    it('400 for invalid status, page, or limit', async () => {
      expect((await request(app).get('/me/events?status=BOGUS').set(OWNER)).status).toBe(400);
      expect((await request(app).get('/me/events?page=0').set(OWNER)).status).toBe(400);
      expect((await request(app).get('/me/events?limit=101').set(OWNER)).status).toBe(400);
    });
  });
});
