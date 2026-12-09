import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockApp } from '../src/app.js';

const EVENT = '44444444-4444-4444-8444-444444444444';

describe('fault injection', () => {
  it('answers health', async () => {
    expect((await request(createMockApp()).get('/health/live')).status).toBe(200);
  });

  it('fail makes one target answer 503 while others stay up, and ok restores it', async () => {
    const app = createMockApp();
    const put = await request(app).put('/__mock/faults/places').send({ mode: 'fail' });
    expect(put.status).toBe(200);

    const down = await request(app).get('/places/venues');
    expect(down.status).toBe(503);
    expect(down.headers['content-type']).toContain('application/problem+json');
    expect((await request(app).get(`/tickets/ticketing/events/${EVENT}/sales`)).status).toBe(404);

    await request(app).put('/__mock/faults/places').send({ mode: 'ok' });
    expect((await request(app).get('/places/venues')).status).toBe(200);
  });

  it('slow delays the answer by delayMs', async () => {
    const app = createMockApp();
    await request(app).put('/__mock/faults/reviews').send({ mode: 'slow', delayMs: 50 });
    const start = Date.now();
    const res = await request(app).get(`/reviews/api/v1/ratings/events/${EVENT}`);
    expect(res.status).toBe(200);
    expect(Date.now() - start).toBeGreaterThanOrEqual(45);
  });

  it('slow defaults to 5000 ms (reported by GET)', async () => {
    const app = createMockApp();
    await request(app).put('/__mock/faults/tickets').send({ mode: 'slow' });
    const res = await request(app).get('/__mock/faults');
    expect(res.body).toEqual({
      places: { mode: 'ok' },
      tickets: { mode: 'slow', delayMs: 5000 },
      reviews: { mode: 'ok' },
    });
  });

  it('answers 404 for an unknown target', async () => {
    const res = await request(createMockApp())
      .put('/__mock/faults/promoters')
      .send({ mode: 'fail' });
    expect(res.status).toBe(404);
  });

  it('answers 400 for a bad mode', async () => {
    const res = await request(createMockApp())
      .put('/__mock/faults/places')
      .send({ mode: 'explode' });
    expect(res.status).toBe(400);
  });
});
