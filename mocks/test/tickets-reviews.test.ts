import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockApp } from '../src/app.js';

describe('tickets mock', () => {
  it('defaults ticketsSold to 0', async () => {
    const eventId = randomUUID();
    const res = await request(createMockApp()).get(`/tickets/events/${eventId}/tickets-sold`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eventId, ticketsSold: 0 });
  });

  it('returns the value set through the PUT', async () => {
    const app = createMockApp();
    const eventId = randomUUID();
    const put = await request(app)
      .put(`/tickets/__mock/tickets-sold/${eventId}`)
      .send({ ticketsSold: 42 });
    expect(put.status).toBe(200);
    const res = await request(app).get(`/tickets/events/${eventId}/tickets-sold`);
    expect(res.body).toEqual({ eventId, ticketsSold: 42 });
  });

  it('rejects an invalid ticketsSold', async () => {
    const res = await request(createMockApp())
      .put(`/tickets/__mock/tickets-sold/${randomUUID()}`)
      .send({ ticketsSold: -1 });
    expect(res.status).toBe(400);
  });
});

describe('reviews mock', () => {
  it('returns the rating without reviews', async () => {
    const res = await request(createMockApp()).get(`/reviews/events/${randomUUID()}/rating`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ averageRating: 4.2, reviewCount: 2 });
  });

  it('includes two reviews when asked', async () => {
    const res = await request(createMockApp()).get(
      `/reviews/events/${randomUUID()}/rating?includeReviews=true`,
    );
    expect(res.body.averageRating).toBe(4.2);
    expect(res.body.reviewCount).toBe(2);
    expect(res.body.reviews).toHaveLength(2);
    expect(res.body.reviews[0]).toEqual(
      expect.objectContaining({ reviewId: expect.any(String), rating: expect.any(Number) }),
    );
  });
});
