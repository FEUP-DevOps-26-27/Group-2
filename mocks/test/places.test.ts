import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { bookingCancelledMessageSchema } from '@group2/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMockApp } from '../src/app.js';
import type { CancellationPublisher } from '../src/booking-cancelled-publisher.js';

const PORTO_500 = '11111111-1111-4111-8111-111111111111';
const LISBON_2000 = '22222222-2222-4222-8222-222222222222';
const PORTO_50 = '33333333-3333-4333-8333-333333333333';

const PROMOTER = 'c0ffee00-0000-4000-8000-000000000001';

const booking = (over: Record<string, unknown> = {}) => ({
  promoterId: PROMOTER,
  venueId: PORTO_500,
  eventId: randomUUID(),
  firstDay: '2027-03-01',
  lastDay: '2027-03-03',
  ...over,
});

describe('places mock', () => {
  let app: Express;
  beforeEach(() => {
    app = createMockApp();
  });

  it('serves a seeded venue', async () => {
    const res = await request(app).get(`/places/venues/${PORTO_500}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: PORTO_500,
      address: { city: 'Porto' },
      capacity: 500,
      pricePerDay: '800.00',
      listed: true,
      rating: 4.5,
    });
  });

  it('answers 404 problem for an unknown venue', async () => {
    const res = await request(app).get(`/places/venues/${randomUUID()}`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('searches by city (case-insensitive) and minCapacity', async () => {
    const porto = await request(app).get('/places/venues?city=porto');
    expect(porto.body.map((v: { id: string }) => v.id).sort()).toEqual(
      [PORTO_500, PORTO_50].sort(),
    );
    const big = await request(app).get('/places/venues?city=Porto&minCapacity=100');
    expect(big.body.map((v: { id: string }) => v.id)).toEqual([PORTO_500]);
    const all = await request(app).get('/places/venues?minCapacity=1000');
    expect(all.body.map((v: { id: string }) => v.id)).toEqual([LISBON_2000]);
    const everything = await request(app).get('/places/venues');
    expect(everything.body).toHaveLength(3);
  });

  it('omits rating for an unrated venue', async () => {
    const res = await request(app).get(`/places/venues/${PORTO_50}`);
    expect(res.body).not.toHaveProperty('rating');
  });

  it('creates a first booking', async () => {
    const body = booking();
    const res = await request(app).post('/places/bookings').send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject(body);
    expect(res.body.id).toEqual(expect.any(String));
    expect(res.body.amount).toBe('2400.00');
    expect(res.body).not.toHaveProperty('bookingId');
  });

  it('refuses a second booking of the same event without replacesBookingId', async () => {
    const body = booking();
    await request(app).post('/places/bookings').send(body);
    const res = await request(app)
      .post('/places/bookings')
      .send({ ...body, venueId: LISBON_2000 });
    expect(res.status).toBe(409);
    expect(res.body.type).toMatch(/\/event-already-booked$/);
  });

  it('refuses overlapping days at the same venue', async () => {
    await request(app).post('/places/bookings').send(booking());
    const res = await request(app)
      .post('/places/bookings')
      .send(booking({ firstDay: '2027-03-03', lastDay: '2027-03-05' }));
    expect(res.status).toBe(409);
    expect(res.body.type).toMatch(/\/days-taken$/);
    expect(res.body.type).toBe('/problems/days-taken');
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('allows non-overlapping days at the same venue', async () => {
    await request(app).post('/places/bookings').send(booking());
    const res = await request(app)
      .post('/places/bookings')
      .send(booking({ firstDay: '2027-03-04', lastDay: '2027-03-05' }));
    expect(res.status).toBe(201);
  });

  it('rebooks with replacesBookingId, ignoring the replaced booking', async () => {
    const body = booking();
    const first = await request(app).post('/places/bookings').send(body);
    const second = await request(app)
      .post('/places/bookings')
      .send({ ...body, replacesBookingId: first.body.id });
    expect(second.status).toBe(201);
    const list = await request(app).get(`/places/bookings?eventId=${body.eventId}`);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(second.body.id);
  });

  it('answers 422 unknown-booking for an unknown replacesBookingId', async () => {
    const res = await request(app)
      .post('/places/bookings')
      .send(booking({ replacesBookingId: randomUUID() }));
    expect(res.status).toBe(422);
    expect(res.body.type).toMatch(/\/unknown-booking$/);
  });

  it('answers 422 unknown-venue for an unknown venue', async () => {
    const res = await request(app)
      .post('/places/bookings')
      .send(booking({ venueId: randomUUID() }));
    expect(res.status).toBe(422);
    expect(res.body.type).toMatch(/\/unknown-venue$/);
  });

  it('lists no booking for an event without one', async () => {
    const res = await request(app).get(`/places/bookings?eventId=${randomUUID()}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    const noParam = await request(app).get('/places/bookings');
    expect(noParam.body).toEqual([]);
  });

  it('deletes a booking, then answers 404', async () => {
    const created = await request(app).post('/places/bookings').send(booking());
    const url = `/places/bookings/${created.body.id}`;
    expect((await request(app).delete(url)).status).toBe(204);
    expect((await request(app).delete(url)).status).toBe(404);
  });

  it('answers 400 problem+json when promoterId is missing', async () => {
    const { promoterId: _omitted, ...withoutPromoter } = booking();
    const res = await request(app).post('/places/bookings').send(withoutPromoter);
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('answers 409 booking-ended when deleting a booking whose last day has passed', async () => {
    const created = await request(app)
      .post('/places/bookings')
      .send(booking({ firstDay: '2020-01-01', lastDay: '2020-01-02' }));
    const res = await request(app).delete(`/places/bookings/${created.body.id}`);
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('/problems/booking-ended');
    const list = await request(app).get(`/places/bookings?eventId=${created.body.eventId}`);
    expect(list.body).toHaveLength(1);
  });

  it('answers 400 for an invalid body', async () => {
    const res = await request(app).post('/places/bookings').send({ venueId: 5 });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('answers 400 when lastDay is before firstDay', async () => {
    const res = await request(app)
      .post('/places/bookings')
      .send(booking({ firstDay: '2027-03-05', lastDay: '2027-03-01' }));
    expect(res.status).toBe(400);
  });
});

describe('places mock: cancel booking (dev-only)', () => {
  const recorder = () => {
    const messages: object[] = [];
    const publisher: CancellationPublisher = {
      publish: async (message) => {
        messages.push(message);
      },
    };
    return { messages, publisher };
  };

  it('cancel publishes a valid BookingCancelled and removes the booking', async () => {
    const { messages, publisher } = recorder();
    const app = createMockApp({ cancellations: publisher });
    const body = booking();
    const created = await request(app).post('/places/bookings').send(body);

    const res = await request(app)
      .post(`/places/__mock/bookings/${created.body.id}/cancel`)
      .send({});

    expect(res.status).toBe(202);
    expect(messages).toHaveLength(1);
    const parsed = bookingCancelledMessageSchema.parse(messages[0]);
    expect(parsed.payload).toMatchObject({
      bookingId: created.body.id,
      eventId: body.eventId,
      venueId: body.venueId,
      promoterId: PROMOTER,
      cancelledBy: 'venue-manager',
    });
    expect(parsed.payload).not.toHaveProperty('reason');
    expect(res.body).toEqual(messages[0]);
    const list = await request(app).get(`/places/bookings?eventId=${body.eventId}`);
    expect(list.body).toEqual([]);
  });

  it('cancel uses the promoterId and reason from the body', async () => {
    const { messages, publisher } = recorder();
    const app = createMockApp({ cancellations: publisher });
    const created = await request(app).post('/places/bookings').send(booking());
    const promoterId = randomUUID();
    await request(app)
      .post(`/places/__mock/bookings/${created.body.id}/cancel`)
      .send({ promoterId, reason: 'FIRE' });
    expect(bookingCancelledMessageSchema.parse(messages[0]).payload).toMatchObject({
      promoterId,
      reason: 'FIRE',
    });
  });

  it('cancel of an unknown booking is 404', async () => {
    const { messages, publisher } = recorder();
    const app = createMockApp({ cancellations: publisher });
    const res = await request(app).post(`/places/__mock/bookings/${randomUUID()}/cancel`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(messages).toHaveLength(0);
  });

  it('cancel without a broker is 503 and keeps the booking', async () => {
    const app = createMockApp();
    const body = booking();
    const created = await request(app).post('/places/bookings').send(body);
    const res = await request(app).post(`/places/__mock/bookings/${created.body.id}/cancel`);
    expect(res.status).toBe(503);
    expect(res.body.type).toMatch(/\/broker-not-configured$/);
    const list = await request(app).get(`/places/bookings?eventId=${body.eventId}`);
    expect(list.body).toHaveLength(1);
  });
});
