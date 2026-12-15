import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { eventsRoutes } from '../../../src/adapters/http/routes/events.routes.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { BookPlace } from '../../../src/application/commands/book-place.js';
import { CreateEvent } from '../../../src/application/commands/create-event.js';
import { CancelEvent } from '../../../src/application/commands/cancel-event.js';
import { DeleteEvent } from '../../../src/application/commands/delete-event.js';
import { PublishEvent } from '../../../src/application/commands/publish-event.js';
import { PostponeEvent } from '../../../src/application/commands/postpone-event.js';
import { UpdateEvent } from '../../../src/application/commands/update-event.js';
import { DependencyUnavailableError, PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import { FindEvents } from '../../../src/application/queries/find-events.js';
import { GetEventRating } from '../../../src/application/queries/get-event-rating.js';
import { GetEventDetails } from '../../../src/application/queries/get-event-details.js';
import { ListMyEvents } from '../../../src/application/queries/list-my-events.js';
import { GetReviewEligibility } from '../../../src/application/queries/get-review-eligibility.js';
import { RequestPlaces } from '../../../src/application/queries/request-places.js';
import { CancellationReason } from '../../../src/domain/event-lifecycle.js';
import { Venue } from '../../../src/domain/place.js';
import { aDraft, anEvent } from '../../support/events.js';
import {
  FakePlaces,
  FakePromoters,
  FakeReviews,
  FakeTickets,
  InMemoryEvents,
  SilentLogger,
} from '../../support/fakes.js';
import { asUser, testVerifier, tokenFor } from '../../support/auth.js';
import { createApp } from '../../../src/adapters/http/app.js';
import { eventsRouteDefinitions } from '../../../src/adapters/http/routes/events.routes.js';

const OWNER = await asUser('promoter-1');
const CLIENT = await asUser('promoter-1', ['client']);
const VENUE_ID = randomUUID();

describe('events routes (getEventRating, findEvents, getReviewEligibility, getEventDetails, listMyEvents, createEvent, requestPlaces, bookPlace, cancelEvent, deleteEvent, publishEvent, postponeEvent, updateEvent)', () => {
  const draft = aDraft({ maxTickets: 100 });
  const published = anEvent();
  const ratedEvent = anEvent({ status: 'COMPLETED' });
  const stored = anEvent({ placeId: VENUE_ID, placeName: 'Stored', city: 'Stored City' });
  const completedAtVenue = anEvent({ status: 'COMPLETED', placeId: VENUE_ID });
  let places: FakePlaces;
  let reviews: FakeReviews;
  let promoters: FakePromoters;
  let tickets: FakeTickets;
  let store: InMemoryEvents;
  let app: ReturnType<typeof createApp>;
  let internalApp: ReturnType<typeof createApp>;

  beforeEach(() => {
    places = new FakePlaces();
    reviews = new FakeReviews();
    places.venues.set(
      VENUE_ID,
      Venue.of({ placeId: VENUE_ID, name: 'Coliseu', city: 'Porto', capacity: 500 }),
    );
    promoters = new FakePromoters('promoter-1');
    tickets = new FakeTickets();
    store = new InMemoryEvents(draft, published, completedAtVenue, stored, ratedEvent);
    const refresh = new PlaceCopyRefresh(
      places,
      store.unitOfWork(),
      { recordFallback: () => {} },
      new SilentLogger(),
    );
    const integrationEvents = new IntegrationEventMapper();
    const routes = eventsRoutes({
      getReviewEligibility: new GetReviewEligibility(store),
      findEvents: new FindEvents(store),
      getEventRating: new GetEventRating(store, reviews),
      getEventDetails: new GetEventDetails(store, refresh),
      listMyEvents: new ListMyEvents(store, refresh),
      createEvent: new CreateEvent(promoters, store.unitOfWork()),
      requestPlaces: new RequestPlaces(store, places),
      bookPlace: new BookPlace(
        store,
        store.unitOfWork(),
        integrationEvents,
        places,
        new BookingFlow(places, new SilentLogger()),
      ),
      cancelEvent: new CancelEvent(store.unitOfWork(), integrationEvents),
      deleteEvent: new DeleteEvent(store, store.unitOfWork(), places),
      publishEvent: new PublishEvent(store, store.unitOfWork(), integrationEvents, places),
      postponeEvent: new PostponeEvent(
        store,
        store.unitOfWork(),
        integrationEvents,
        new BookingFlow(places, new SilentLogger()),
      ),
      updateEvent: new UpdateEvent(
        store,
        store.unitOfWork(),
        integrationEvents,
        places,
        tickets,
        new BookingFlow(places, new SilentLogger()),
      ),
    });
    app = createApp({
      logger: pino({ level: 'silent' }),
      routes,
      documentedRoutes: eventsRouteDefinitions,
      verifier: testVerifier,
    });
    internalApp = createApp({
      logger: pino({ level: 'silent' }),
      routes,
      documentedRoutes: eventsRouteDefinitions,
      verifier: testVerifier,
      listener: 'internal',
    });
  });

  describe('GET /events/review-eligibility', () => {
    const query = { venueId: VENUE_ID, userId: 'promoter-1' };
    const eligibility = (q: Record<string, string>, service = 'reviews') =>
      request(internalApp)
        .get('/events/review-eligibility')
        .query(q)
        .set('X-Service-Name', service);

    it('200 true for a COMPLETED event of the user at the venue, false otherwise', async () => {
      const yes = await eligibility(query);
      expect(yes.status).toBe(200);
      expect(yes.body).toEqual({ eligible: true });
      const no = await eligibility({ ...query, userId: 'promoter-2' });
      expect(no.status).toBe(200);
      expect(no.body).toEqual({ eligible: false });
    });

    it('400 when venueId or userId is missing, or venueId is not a uuid', async () => {
      expect((await eligibility({ userId: query.userId })).status).toBe(400);
      expect((await eligibility({ venueId: query.venueId })).status).toBe(400);
      expect((await eligibility({ ...query, venueId: 'venue-1' })).status).toBe(400);
    });

    it('403 for a service other than reviews', async () => {
      expect((await eligibility(query, 'tickets')).status).toBe(403);
    });
  });

  describe('POST /events', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
    const validBody = () => ({
      title: 'Concert',
      description: 'A concert',
      category: 'MUSIC',
      maxTickets: 100,
      startDateTime: inDays(10),
      endDateTime: inDays(11),
    });
    const post = (body: unknown, headers: Record<string, string> = OWNER) =>
      request(app)
        .post('/events')
        .set(headers)
        .send(body as object);

    it('201 with the id of a new DRAFT owned by the caller', async () => {
      const res = await post({ ...validBody(), minAge: 16 });
      expect(res.status).toBe(201);
      const saved = store.get(res.body.eventId as string).toSnapshot();
      expect(saved).toMatchObject({
        promoterId: 'promoter-1',
        status: 'DRAFT',
        placeId: null,
        minAge: 16,
        maxTickets: 100,
      });
      expect(promoters.calls).toEqual(['promoter-1']);
    });

    it('401 without a token, 403 for a client, without calling the Promoter service', async () => {
      expect((await post(validBody(), {})).status).toBe(401);
      const client = await post(validBody(), CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect(promoters.calls).toEqual([]);
    });

    it('403 when the Promoter service does not know the caller', async () => {
      const res = await post(validBody(), await asUser('not-registered'));
      expect(res.status).toBe(403);
      expect(res.body.type).toBe('urn:group2:problem:not-a-promoter');
    });

    it('503 when the Promoter service is unavailable', async () => {
      promoters.failure = new DependencyUnavailableError('promoter-service');
      expect((await post(validBody())).status).toBe(503);
    });

    // One instant for both fields: two inDays(10) calls can land on different milliseconds.
    const sameInstant = inDays(10);
    it.each([
      ['an unknown category', { category: 'CINEMA' }],
      ['maxTickets = 0', { maxTickets: 0 }],
      ['a non-integer maxTickets', { maxTickets: 1.5 }],
      ['a negative minAge', { minAge: -1 }],
      ['an empty title', { title: '  ' }],
      ['a date that is not ISO 8601', { startDateTime: 'tomorrow' }],
      ['startDateTime == endDateTime', { startDateTime: sameInstant, endDateTime: sameInstant }],
      ['startDateTime after endDateTime', { startDateTime: inDays(11), endDateTime: inDays(10) }],
      ['startDateTime in the past', { startDateTime: inDays(-1), endDateTime: inDays(1) }],
    ])('400 for %s, without calling the Promoter service', async (_case, overrides) => {
      const res = await post({ ...validBody(), ...overrides });
      expect(res.status).toBe(400);
      expect(promoters.calls).toEqual([]);
    });

    it('400 when a required field is missing', async () => {
      const { title: _title, ...body } = validBody();
      expect((await post(body)).status).toBe(400);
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
      const res = await request(app).get(`/events/${stored.eventId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        eventId: stored.eventId,
        status: 'PUBLISHED',
        placeName: 'Stored',
        city: 'Stored City',
      });
      expect(places.getVenueCalls).toHaveLength(0);
    });

    it('200 for owner with refreshed place copy, or stored copy when Places is down', async () => {
      const fresh = await request(app).get(`/events/${stored.eventId}`).set(OWNER);
      expect(fresh.status).toBe(200);
      expect(fresh.body.placeName).toBe('Coliseu');
      expect(fresh.body.city).toBe('Porto');

      places.failure = new DependencyUnavailableError('places');
      const fallback = await request(app).get(`/events/${stored.eventId}`).set(OWNER);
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

  describe('GET /events', () => {
    it('200 publicly with PUBLISHED events only, supporting filters and pagination', async () => {
      const res = await request(app).get('/events?category=MUSIC&city=Porto&page=1&limit=10');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items[0].eventId).toBe(published.eventId);
    });

    // #87: Group 4's frontend sends its token on public reads; a stale one must not hide the list.
    it('200 as anonymous with an invalid or expired token on GET /events and GET /events/:eventId', async () => {
      const expired = await tokenFor('promoter-1', ['promoter'], { expiresIn: '-1m' });
      for (const header of [`Bearer ${expired}`, 'Bearer nonsense']) {
        const list = await request(app).get('/events').set('Authorization', header);
        expect(list.status).toBe(200);
        expect(list.body.total).toBeGreaterThan(0);

        const one = await request(app)
          .get(`/events/${published.eventId}`)
          .set('Authorization', header);
        expect(one.status).toBe(200);
        expect(one.body.eventId).toBe(published.eventId);

        // A DRAFT stays hidden: the caller is anonymous, not its owner.
        const hidden = await request(app)
          .get(`/events/${draft.eventId}`)
          .set('Authorization', header);
        expect(hidden.status).toBe(404);
      }
      // A route that needs a caller still refuses the same token.
      const mine = await request(app).get('/me/events').set('Authorization', `Bearer ${expired}`);
      expect(mine.status).toBe(401);
      expect(mine.body.type).toBe('urn:group2:problem:invalid-token');
    });

    it('400 for invalid category, date, page, or limit', async () => {
      expect((await request(app).get('/events?category=NOPE')).status).toBe(400);
      expect((await request(app).get('/events?from=not-a-date')).status).toBe(400);
      expect((await request(app).get('/events?page=0')).status).toBe(400);
      expect((await request(app).get('/events?limit=101')).status).toBe(400);
    });
  });

  describe('GET /me/events', () => {
    it('401 without token, 403 for client, 200 for promoter with status filter and pagination', async () => {
      expect((await request(app).get('/me/events')).status).toBe(401);
      expect((await request(app).get('/me/events').set(CLIENT)).status).toBe(403);

      const all = await request(app).get('/me/events').set(OWNER);
      expect(all.status).toBe(200);
      expect(all.body.total).toBe(5);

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

  describe('POST /events/:eventId/cancel', () => {
    const cancel = (
      eventId: string,
      body: unknown = { reason: 'Artist ill' },
      headers: Record<string, string> = OWNER,
    ) =>
      request(app)
        .post(`/events/${eventId}/cancel`)
        .set(headers)
        .send(body as object);

    it('204 on a PUBLISHED event and writes EventCancelled to the outbox', async () => {
      const res = await cancel(published.eventId, { reason: '  Artist ill  ' });
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(store.get(published.eventId).status).toBe('CANCELLED');
      expect(store.outbox.map((m) => m.type)).toEqual(['EventCancelled']);
    });

    it('400 for an invalid event id or invalid reason', async () => {
      expect((await cancel('nope')).status).toBe(400);
      expect((await cancel(published.eventId, {})).status).toBe(400);
      expect((await cancel(published.eventId, { reason: '   ' })).status).toBe(400);
      expect(
        (
          await cancel(published.eventId, {
            reason: 'x'.repeat(CancellationReason.MAX_LENGTH + 1),
          })
        ).status,
      ).toBe(400);
      expect(store.outbox).toHaveLength(0);
    });

    it('401 without a token, 403 for a client, then 204 for the promoter owner', async () => {
      expect((await cancel(published.eventId, { reason: 'Artist ill' }, {})).status).toBe(401);
      const client = await cancel(published.eventId, { reason: 'Artist ill' }, CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect(store.outbox).toHaveLength(0);
      expect((await cancel(published.eventId)).status).toBe(204);
    });

    it('403 for another promoter', async () => {
      const res = await cancel(published.eventId, { reason: 'x' }, await asUser('someone'));
      expect(res.status).toBe(403);
      expect(res.body.type).toBe('urn:group2:problem:not-event-owner');
      expect(store.outbox).toHaveLength(0);
    });

    it('404 for an unknown event', async () => {
      expect((await cancel(randomUUID())).status).toBe(404);
    });

    it('409 when not PUBLISHED (DRAFT, COMPLETED, or already CANCELLED)', async () => {
      const completed = anEvent({ status: 'COMPLETED' });
      const cancelled = anEvent({ status: 'CANCELLED' });
      store = new InMemoryEvents(draft, completed, cancelled);
      const routes = eventsRoutes({
        requestPlaces: new RequestPlaces(store, places),
        bookPlace: new BookPlace(
          store,
          store.unitOfWork(),
          new IntegrationEventMapper(),
          places,
          new BookingFlow(places, new SilentLogger()),
        ),
        cancelEvent: new CancelEvent(store.unitOfWork(), new IntegrationEventMapper()),
      });
      app = createApp({
        logger: pino({ level: 'silent' }),
        routes,
        documentedRoutes: eventsRouteDefinitions,
        verifier: testVerifier,
      });

      for (const e of [draft, completed, cancelled]) {
        const res = await cancel(e.eventId);
        expect(res.status).toBe(409);
        expect(res.body.type).toBe('urn:group2:problem:invalid-event-state');
      }
      expect(store.outbox).toHaveLength(0);
    });
  });
  describe('DELETE /events/:eventId', () => {
    const del = (eventId: string, headers: Record<string, string> = OWNER) =>
      request(app).delete(`/events/${eventId}`).set(headers);

    it('204 for a DRAFT without a booking; the event is gone', async () => {
      const res = await del(draft.eventId);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(store.has(draft.eventId)).toBe(false);
      expect(places.cancelCalls).toEqual([]);
    });

    it('204 for a DRAFT with a booking: the booking is cancelled first', async () => {
      const booked = aDraft({
        placeId: VENUE_ID,
        reservationId: 'booking-1',
        placeName: 'Coliseu',
        city: 'Porto',
      });
      await store.add(booked);
      expect((await del(booked.eventId)).status).toBe(204);
      expect(places.cancelCalls).toEqual(['booking-1']);
      expect(store.has(booked.eventId)).toBe(false);
    });

    it('400 for an invalid event id', async () => {
      expect((await del('nope')).status).toBe(400);
    });

    it('401 without a token, 403 for a client, 403 for another user', async () => {
      expect((await del(draft.eventId, {})).status).toBe(401);
      const client = await del(draft.eventId, CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect((await del(draft.eventId, await asUser('someone'))).status).toBe(403);
      expect(store.has(draft.eventId)).toBe(true);
    });

    it('404 for an unknown event', async () => {
      expect((await del(randomUUID())).status).toBe(404);
    });

    it('409 when the event is not a DRAFT', async () => {
      expect((await del(published.eventId)).status).toBe(409);
      expect(store.has(published.eventId)).toBe(true);
      expect(places.cancelCalls).toEqual([]);
    });

    it('503 when Places is unavailable; the event is kept', async () => {
      const booked = aDraft({
        placeId: VENUE_ID,
        reservationId: 'booking-2',
        placeName: 'Coliseu',
        city: 'Porto',
      });
      await store.add(booked);
      places.cancelBooking = () => Promise.reject(new DependencyUnavailableError('places'));
      expect((await del(booked.eventId)).status).toBe(503);
      expect(store.has(booked.eventId)).toBe(true);
    });
  });
  describe('POST /events/:eventId/publish', () => {
    const publish = (eventId: string, headers: Record<string, string> = OWNER) =>
      request(app).post(`/events/${eventId}/publish`).set(headers);
    const DAY = 24 * 60 * 60 * 1000;
    const bookedDraft = (overrides: Parameters<typeof aDraft>[0] = {}) =>
      aDraft({
        maxTickets: 100,
        placeId: VENUE_ID,
        reservationId: randomUUID(),
        placeName: 'Old name',
        city: 'Old city',
        startDateTime: new Date(Date.now() + 10 * DAY),
        endDateTime: new Date(Date.now() + 11 * DAY),
        ...overrides,
      });

    it('204: PUBLISHED, place copy refreshed, EventPublished in the outbox', async () => {
      const draftWithPlace = bookedDraft();
      await store.add(draftWithPlace);
      const res = await publish(draftWithPlace.eventId);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      const saved = store.get(draftWithPlace.eventId);
      expect(saved.status).toBe('PUBLISHED');
      expect(saved.booking).toMatchObject({ placeName: 'Coliseu', city: 'Porto' });
      expect(store.outbox.map((m) => m.type)).toEqual(['EventPublished']);
    });

    it('400 for an invalid event id', async () => {
      expect((await publish('nope')).status).toBe(400);
    });

    it('401 without a token, 403 for a client, 403 for another user', async () => {
      const draftWithPlace = bookedDraft();
      await store.add(draftWithPlace);
      expect((await publish(draftWithPlace.eventId, {})).status).toBe(401);
      const client = await publish(draftWithPlace.eventId, CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect((await publish(draftWithPlace.eventId, await asUser('someone'))).status).toBe(403);
      expect(store.get(draftWithPlace.eventId).status).toBe('DRAFT');
    });

    it('404 for an unknown event', async () => {
      expect((await publish(randomUUID())).status).toBe(404);
    });

    it('409 when not a DRAFT, without a place, or already started', async () => {
      expect((await publish(published.eventId)).status).toBe(409);
      const noPlace = await publish(draft.eventId);
      expect(noPlace.status).toBe(409);
      expect(noPlace.body.type).toBe('urn:group2:problem:no-place-booked');
      const started = bookedDraft({
        startDateTime: new Date(Date.now() - DAY),
        endDateTime: new Date(Date.now() + DAY),
      });
      await store.add(started);
      const res = await publish(started.eventId);
      expect(res.status).toBe(409);
      expect(res.body.type).toBe('urn:group2:problem:event-already-started');
      expect(places.getVenueCalls).toEqual([]);
      expect(store.outbox).toEqual([]);
    });

    it('409 when the place holds fewer people than maxTickets', async () => {
      const tooBig = bookedDraft({ maxTickets: 1000 });
      await store.add(tooBig);
      const res = await publish(tooBig.eventId);
      expect(res.status).toBe(409);
      expect(res.body.type).toBe('urn:group2:problem:capacity-exceeded');
      expect(store.get(tooBig.eventId).status).toBe('DRAFT');
    });

    it('422 when Places does not know the booked venue', async () => {
      const unknown = bookedDraft({ placeId: randomUUID() });
      await store.add(unknown);
      expect((await publish(unknown.eventId)).status).toBe(422);
    });

    it('503 when Places is unavailable; the event stays a DRAFT', async () => {
      const draftWithPlace = bookedDraft();
      await store.add(draftWithPlace);
      places.failure = new DependencyUnavailableError('places');
      expect((await publish(draftWithPlace.eventId)).status).toBe(503);
      expect(store.get(draftWithPlace.eventId).status).toBe('DRAFT');
      expect(store.outbox).toEqual([]);
    });
  });
  describe('POST /events/:eventId/postpone', () => {
    const postpone = (eventId: string, body: unknown, headers: Record<string, string> = OWNER) =>
      request(app)
        .post(`/events/${eventId}/postpone`)
        .set(headers)
        .send(body as object);
    // `published` is booked for 2027-01-10, 20:00–23:00 UTC.
    const sameDay = {
      newStartDateTime: '2027-01-10T21:00:00Z',
      newEndDateTime: '2027-01-10T23:30:00Z',
    };
    const otherDay = {
      newStartDateTime: '2027-02-14T20:00:00Z',
      newEndDateTime: '2027-02-14T23:00:00Z',
    };

    it('204 for a time-only change: no Rebooking, EventPostponed in the outbox', async () => {
      const res = await postpone(published.eventId, sameDay);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      const saved = store.get(published.eventId);
      expect(saved.schedule.startDateTime).toEqual(new Date(sameDay.newStartDateTime));
      expect(saved.reservationId).toBe(published.reservationId);
      expect(places.bookCalls).toEqual([]);
      expect(store.outbox.map((m) => m.type)).toEqual(['EventPostponed']);
    });

    it('204 for a day change: Rebooking with Places, new booking id kept', async () => {
      const res = await postpone(published.eventId, otherDay);
      expect(res.status).toBe(204);
      expect(places.bookCalls).toHaveLength(1);
      expect(places.bookCalls[0]?.replacesBookingId).toBe(published.reservationId);
      expect(store.get(published.eventId).reservationId).toBe('booking-new');
      expect(store.outbox.map((m) => m.type)).toEqual(['EventPostponed']);
    });

    it('400 for an invalid id or body, end before start, or end in the past', async () => {
      expect((await postpone('nope', otherDay)).status).toBe(400);
      expect((await postpone(published.eventId, {})).status).toBe(400);
      expect(
        (await postpone(published.eventId, { ...otherDay, newStartDateTime: 'tomorrow' })).status,
      ).toBe(400);
      expect(
        (
          await postpone(published.eventId, {
            newStartDateTime: otherDay.newEndDateTime,
            newEndDateTime: otherDay.newStartDateTime,
          })
        ).status,
      ).toBe(400);
      const past = await postpone(published.eventId, {
        newStartDateTime: '2020-01-01T20:00:00Z',
        newEndDateTime: '2020-01-01T23:00:00Z',
      });
      expect(past.status).toBe(400);
      expect(past.body.type).toBe('urn:group2:problem:end-in-past');
      expect(places.bookCalls).toEqual([]);
    });

    it('401 without a token, 403 for a client, 403 for another user', async () => {
      expect((await postpone(published.eventId, otherDay, {})).status).toBe(401);
      const client = await postpone(published.eventId, otherDay, CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect((await postpone(published.eventId, otherDay, await asUser('x'))).status).toBe(403);
      expect(places.bookCalls).toEqual([]);
    });

    it('404 for an unknown event', async () => {
      expect((await postpone(randomUUID(), otherDay)).status).toBe(404);
    });

    it('409 when the event is not PUBLISHED', async () => {
      expect((await postpone(draft.eventId, otherDay)).status).toBe(409);
      expect(places.bookCalls).toEqual([]);
    });

    it('409 and 422 when Places refuses the Rebooking; nothing is saved', async () => {
      places.bookFailure = new PlacesRefusedError('conflict', 'days-taken', 'taken');
      expect((await postpone(published.eventId, otherDay)).status).toBe(409);
      places.bookFailure = new PlacesRefusedError('unprocessable', 'invalid', 'invalid');
      expect((await postpone(published.eventId, otherDay)).status).toBe(422);
      expect(store.get(published.eventId).reservationId).toBe(published.reservationId);
      expect(store.outbox).toEqual([]);
    });

    it('503 when Places is unavailable', async () => {
      places.bookFailure = new DependencyUnavailableError('places');
      expect((await postpone(published.eventId, otherDay)).status).toBe(503);
      expect(store.outbox).toEqual([]);
    });
  });
  describe('PUT /events/:eventId', () => {
    // `published` is booked at venue-1 (capacity 500).
    beforeEach(() => {
      places.venues.set(
        'venue-1',
        Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 }),
      );
    });

    const put = (eventId: string, body: unknown, headers: Record<string, string> = OWNER) =>
      request(app)
        .put(`/events/${eventId}`)
        .set(headers)
        .send(body as object);
    const body = (overrides: Record<string, unknown> = {}) => ({
      title: 'Concert',
      description: 'A concert',
      category: 'MUSIC',
      maxTickets: 100,
      ...overrides,
    });

    it('204 for a DRAFT: details saved, no other group called', async () => {
      const res = await put(draft.eventId, body({ title: 'New', minAge: 16 }));
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(store.get(draft.eventId).toSnapshot()).toMatchObject({ title: 'New', minAge: 16 });
      expect(tickets.calls).toEqual([]);
      expect(places.getVenueCalls).toEqual([]);
    });

    it('204 for a DRAFT getting its first place: Booking with Places', async () => {
      expect((await put(draft.eventId, body({ placeId: VENUE_ID }))).status).toBe(204);
      expect(places.bookCalls).toHaveLength(1);
      expect(store.get(draft.eventId).booking?.placeId).toBe(VENUE_ID);
    });

    it('204 for a PUBLISHED new title: EventUpdated in the outbox', async () => {
      expect((await put(published.eventId, body({ title: 'Renamed' }))).status).toBe(204);
      expect(store.outbox.map((m) => m.type)).toEqual(['EventUpdated']);
    });

    it('204 for a PUBLISHED new place: Rebooking and EventPlaceChanged', async () => {
      const res = await put(published.eventId, body({ placeId: VENUE_ID }));
      expect(res.status).toBe(204);
      expect(places.bookCalls[0]?.replacesBookingId).toBe(published.reservationId);
      expect(store.outbox.map((m) => m.type)).toEqual(['EventPlaceChanged']);
    });

    it('400 for an invalid id or body', async () => {
      expect((await put('nope', body())).status).toBe(400);
      expect((await put(draft.eventId, body({ category: 'CINEMA' }))).status).toBe(400);
      expect((await put(draft.eventId, body({ maxTickets: 0 }))).status).toBe(400);
      expect((await put(draft.eventId, body({ minAge: -1 }))).status).toBe(400);
      expect((await put(draft.eventId, body({ placeId: 'x' }))).status).toBe(400);
      expect((await put(draft.eventId, { title: 'Only a title' })).status).toBe(400);
    });

    it('401 without a token, 403 for a client, 403 for another user', async () => {
      expect((await put(draft.eventId, body(), {})).status).toBe(401);
      const client = await put(draft.eventId, body(), CLIENT);
      expect(client.status).toBe(403);
      expect(client.body.type).toBe('urn:group2:problem:forbidden-role');
      expect((await put(draft.eventId, body(), await asUser('x'))).status).toBe(403);
    });

    it('404 for an unknown event', async () => {
      expect((await put(randomUUID(), body())).status).toBe(404);
    });

    it('409 for a CANCELLED event', async () => {
      const cancelled = anEvent({ status: 'CANCELLED' });
      await store.add(cancelled);
      expect((await put(cancelled.eventId, body())).status).toBe(409);
    });

    it('409 when maxTickets is below the tickets taken or above the capacity', async () => {
      tickets.taken.set(published.eventId, 50);
      const sold = await put(published.eventId, body({ maxTickets: 49 }));
      expect(sold.status).toBe(409);
      expect(sold.body.type).toBe('urn:group2:problem:tickets-already-sold');
      const big = await put(published.eventId, body({ maxTickets: 600, placeId: VENUE_ID }));
      expect(big.status).toBe(409);
      expect(big.body.type).toBe('urn:group2:problem:capacity-exceeded');
      expect(places.bookCalls).toEqual([]);
    });

    it('409 and 422 when Places refuses the booking', async () => {
      places.bookFailure = new PlacesRefusedError('conflict', 'days-taken', 'taken');
      expect((await put(published.eventId, body({ placeId: VENUE_ID }))).status).toBe(409);
      places.bookFailure = null;
      expect((await put(published.eventId, body({ placeId: randomUUID() }))).status).toBe(422);
    });

    it('503 when Tickets or Places is unavailable', async () => {
      tickets.failure = new DependencyUnavailableError('tickets');
      expect((await put(published.eventId, body({ maxTickets: 40 }))).status).toBe(503);
      tickets.failure = null;
      places.failure = new DependencyUnavailableError('places');
      expect((await put(published.eventId, body({ maxTickets: 40 }))).status).toBe(503);
      expect(store.outbox).toEqual([]);
    });
  });

  describe('GET /events/:eventId/rating', () => {
    it('200 with summary by default, and includes reviews when includeReviews=true', async () => {
      const summary = await request(app).get(`/events/${ratedEvent.eventId}/rating`).set(CLIENT);
      expect(summary.status).toBe(200);
      expect(summary.body).toEqual({ averageRating: 4.5, reviewCount: 2 });

      const detailed = await request(app)
        .get(`/events/${ratedEvent.eventId}/rating?includeReviews=true`)
        .set(CLIENT);
      expect(detailed.status).toBe(200);
      expect(detailed.body).toEqual({
        averageRating: 4.5,
        reviewCount: 2,
        reviews: [
          { reviewId: 'r1', rating: 5, comment: 'Great', createdAt: '2027-01-12T10:00:00Z' },
        ],
      });
    });

    it('200 with {} without calling Reviews when the event is not COMPLETED', async () => {
      const res = await request(app)
        .get(`/events/${published.eventId}/rating?includeReviews=true`)
        .set(CLIENT);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({});
      expect(reviews.calls).toHaveLength(0);
    });

    it('400 for an invalid eventId or includeReviews query', async () => {
      expect((await request(app).get('/events/nope/rating').set(CLIENT)).status).toBe(400);
      expect(
        (
          await request(app)
            .get(`/events/${ratedEvent.eventId}/rating?includeReviews=yes`)
            .set(CLIENT)
        ).status,
      ).toBe(400);
    });

    it('401 without a token', async () => {
      expect((await request(app).get(`/events/${ratedEvent.eventId}/rating`)).status).toBe(401);
    });

    it('404 for an unknown event or a DRAFT requested by a non-owner', async () => {
      expect((await request(app).get(`/events/${randomUUID()}/rating`).set(CLIENT)).status).toBe(
        404,
      );
      const other = await asUser('someone-else', ['client']);
      expect((await request(app).get(`/events/${draft.eventId}/rating`).set(other)).status).toBe(
        404,
      );
    });

    it('503 when Reviews is unavailable', async () => {
      reviews.failure = new DependencyUnavailableError('reviews');
      expect(
        (await request(app).get(`/events/${ratedEvent.eventId}/rating`).set(CLIENT)).status,
      ).toBe(503);
    });
  });
});
