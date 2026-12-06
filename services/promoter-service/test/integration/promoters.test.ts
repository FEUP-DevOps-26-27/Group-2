import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { InMemoryPromoterRepository } from '../../src/adapters/db/in-memory-promoter-repository.js';
import { createApp } from '../../src/adapters/http/app.js';
import { createPromotersRouter } from '../../src/adapters/http/promoters-router.js';
import { RegisterPromoter } from '../../src/application/commands/register-promoter.js';
import { createLogger } from '../../src/shared/logger.js';

function buildTestApp() {
  const logger = createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' });
  const promoterRepository = new InMemoryPromoterRepository();
  const registerPromoter = new RegisterPromoter(promoterRepository);

  return createApp({
    logger,
    registerRoutes: (app) => {
      app.use('/promoters', createPromotersRouter({ registerPromoter }));
    },
  });
}

describe('POST /promoters', () => {
  it('registers a promoter and returns 201 with promoterId equal to X-User-Id', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ promoterId: 'user-123' });
  });

  it('returns 400 problem+json for invalid NIF', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: '123456780', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:invalid-tax-id',
      status: 400,
      title: 'Bad Request',
      instance: '/promoters',
    });
    expect(res.body.detail).toContain('Invalid tax ID (NIF)');
  });

  it('returns 409 problem+json when NIF is already registered', async () => {
    const app = buildTestApp();

    await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: '123456789', contactEmail: 'first@example.com' })
      .expect(201);

    const res = await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-456')
      .send({ taxId: '123456789', contactEmail: 'second@example.com' });

    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:tax-id-already-registered',
      status: 409,
      title: 'Conflict',
      instance: '/promoters',
    });
  });

  it('returns 409 problem+json when user is already a promoter', async () => {
    const app = buildTestApp();

    await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: '123456789', contactEmail: 'first@example.com' })
      .expect(201);

    const res = await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: '501442600', contactEmail: 'second@example.com' });

    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:already-promoter',
      status: 409,
      title: 'Conflict',
      instance: '/promoters',
    });
  });

  it('returns 401 problem+json when X-User-Id header is missing', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      status: 401,
      title: 'Unauthorized',
      instance: '/promoters',
    });
  });

  it('returns 400 problem+json when required fields are missing or non-string', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .set('X-User-Id', 'user-123')
      .send({ taxId: 123456789 });

    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      status: 400,
      title: 'Bad Request',
      instance: '/promoters',
    });
  });
});
