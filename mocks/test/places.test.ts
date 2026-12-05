import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMockApp } from '../src/app.js';

const PORTO_500 = '11111111-1111-4111-8111-111111111111';
const LISBON_2000 = '22222222-2222-4222-8222-222222222222';
const PORTO_50 = '33333333-3333-4333-8333-333333333333';

const booking = (over: Record<string, unknown> = {}) => ({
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
    expect(res.body).toMatchObject({ venueId: PORTO_500, city: 'Porto', capacity: 500 });
  });

  it('answers 404 problem for an unknown venue', async () => {
    const res = await request(app).get(`/places/venues/${randomUUID()}`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('searches by city (case-insensitive) and minCapacity', async () => {
    const porto = await request(app).get('/places/venues?city=porto');
    expect(porto.body.map((v: { venueId: string }) => v.venueId).sort()).toEqual(
      [PORTO_500, PORTO_50].sort(),
    );
    const big = await request(app).get('/places/venues?city=Porto&minCapacity=100');
    expect(big.body.map((v: { venueId: string }) => v.venueId)).toEqual([PORTO_500]);
    const all = await request(app).get('/places/venues?minCapacity=1000');
    expect(all.body.map((v: { venueId: string }) => v.venueId)).toEqual([LISBON_2000]);
    const everything = await request(app).get('/places/venues');
    expect(everything.body).toHaveLength(3);
  });

  it('creates a first booking', async () => {
    const body = booking();
    const res = await request(app).post('/places/bookings').send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject(body);
    expect(res.body.bookingId).toEqual(expect.any(String));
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
    expect(res.body.type).toBe('https://places.mock/problems/days-taken');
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
      .send({ ...body, replacesBookingId: first.body.bookingId });
    expect(second.status).toBe(201);
    const list = await request(app).get(`/places/bookings?eventId=${body.eventId}`);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].bookingId).toBe(second.body.bookingId);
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
    const url = `/places/bookings/${created.body.bookingId}`;
    expect((await request(app).delete(url)).status).toBe(204);
    expect((await request(app).delete(url)).status).toBe(404);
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
