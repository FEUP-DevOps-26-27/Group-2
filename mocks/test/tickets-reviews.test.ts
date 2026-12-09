import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockApp } from '../src/app.js';

describe('tickets mock', () => {
  it('defaults taken to 0', async () => {
    const eventId = randomUUID();
    const res = await request(createMockApp()).get(`/tickets/ticketing/events/${eventId}/sales`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eventId, maxTickets: null, taken: 0, ticketTypes: [] });
  });

  it('returns the value set through the PUT', async () => {
    const app = createMockApp();
    const eventId = randomUUID();
    const put = await request(app)
      .put(`/tickets/__mock/tickets-taken/${eventId}`)
      .send({ taken: 42 });
    expect(put.status).toBe(200);
    const res = await request(app).get(`/tickets/ticketing/events/${eventId}/sales`);
    expect(res.body).toMatchObject({ eventId, taken: 42 });
  });

  it('rejects an invalid taken', async () => {
    const res = await request(createMockApp())
      .put(`/tickets/__mock/tickets-taken/${randomUUID()}`)
      .send({ taken: -1 });
    expect(res.status).toBe(400);
  });
});

describe('reviews mock', () => {
  it('returns the event rating', async () => {
    const eventId = randomUUID();
    const res = await request(createMockApp()).get(`/reviews/api/v1/ratings/events/${eventId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ eventId, average: 4.2, count: 2 });
    expect(res.body.distribution).toEqual(expect.objectContaining({ '5': expect.any(Number) }));
    expect(res.body.stampedAt).toEqual(expect.any(String));
  });

  it('lists two reviews of the event', async () => {
    const eventId = randomUUID();
    const res = await request(createMockApp()).get(
      `/reviews/api/v1/reviews?eventId=${eventId}&target=EVENT`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toEqual(
      expect.objectContaining({
        reviewId: expect.any(String),
        eventId,
        target: 'EVENT',
        venueId: null,
        rating: expect.any(Number),
      }),
    );
    expect(res.body[1].content).toBeNull();
  });
});
