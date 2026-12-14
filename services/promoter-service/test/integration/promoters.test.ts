import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createJwtVerifier, type JwtVerifier } from '@group2/auth';
import { createTestIssuer, type TestIssuer } from '@group2/auth/testing';
import type { PromoterRepository } from '../../src/application/ports/promoter-repository.js';
import type { Promoter } from '../../src/domain/promoter.js';
import { createApp } from '../../src/adapters/http/app.js';
import { promotersRoutes } from '../../src/adapters/http/routes/promoters.routes.js';
import { RegisterPromoter } from '../../src/application/commands/register-promoter.js';
import { UpdatePromoterProfile } from '../../src/application/commands/update-promoter-profile.js';
import { GetPromoterProfile } from '../../src/application/queries/get-promoter-profile.js';
import { GetTaxId } from '../../src/application/queries/get-tax-id.js';
import { createLogger } from '../../src/shared/logger.js';

const TEST_ISSUER = 'http://users.test';
let issuer: TestIssuer;
let verifier: JwtVerifier;

beforeAll(async () => {
  issuer = await createTestIssuer({ issuer: TEST_ISSUER });
  verifier = createJwtVerifier({ issuer: TEST_ISSUER, keys: issuer.keys });
});

function buildTestApp(listener: 'public' | 'internal' = 'public') {
  const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
  const byId = new Map<string, Promoter>();
  const promoterRepository: PromoterRepository = {
    async findById(promoterId) {
      return byId.get(promoterId) ?? null;
    },
    async findByTaxId(taxId) {
      for (const p of byId.values()) {
        if (p.taxId.value === taxId) return p;
      }
      return null;
    },
    async save(promoter) {
      byId.set(promoter.promoterId, promoter);
    },
  };
  const registerPromoter = new RegisterPromoter(promoterRepository);
  const updatePromoterProfile = new UpdatePromoterProfile(promoterRepository);
  const getPromoterProfile = new GetPromoterProfile(promoterRepository);
  const getTaxId = new GetTaxId(promoterRepository, 'tickets');

  return createApp({
    logger,
    verifier,
    listener,
    routes: promotersRoutes({
      registerPromoter,
      updatePromoterProfile,
      getPromoterProfile,
      getTaxId,
    }),
  });
}

describe('POST /promoters', () => {
  it('registers a promoter and returns 201 with promoterId equal to X-User-Id', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ promoterId: 'user-123' });
  });

  it('returns 400 problem+json for invalid NIF', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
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
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'first@example.com' })
      .expect(201);

    const res = await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-456' })}`)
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
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'first@example.com' })
      .expect(201);

    const res = await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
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

  it("returns 200 to Group 3's billing service on the internal listener", async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ taxId: '123456789' });
  });

  it('returns 403 to any other service', async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'events');

    expect(res.status).toBe(403);
  });

  it('ignores X-Service-Name on the public listener (401)', async () => {
    const app = buildTestApp('public');

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(401);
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
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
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

describe('PUT /promoters/me', () => {
  it('updates taxId and contactEmail and returns 200', async () => {
    const app = buildTestApp();

    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'old@example.com' })
      .expect(201);

    const res = await request(app)
      .put('/promoters/me')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '501442600', contactEmail: 'new@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      promoterId: 'user-123',
      taxId: '501442600',
      contactEmail: 'new@example.com',
    });
  });

  it('returns 403 problem+json when user is not a promoter', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .put('/promoters/me')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'non-promoter' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:not-a-promoter',
      status: 403,
      title: 'Forbidden',
      instance: '/promoters/me',
    });
  });

  it('returns 400 problem+json for invalid NIF', async () => {
    const app = buildTestApp();

    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'old@example.com' })
      .expect(201);

    const res = await request(app)
      .put('/promoters/me')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456780', contactEmail: 'new@example.com' });

    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:invalid-tax-id',
      status: 400,
      title: 'Bad Request',
      instance: '/promoters/me',
    });
    expect(res.body.detail).toContain('Invalid tax ID (NIF)');
  });

  it('returns 409 problem+json when NIF is already registered by another promoter', async () => {
    const app = buildTestApp();

    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'first@example.com' })
      .expect(201);

    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-456' })}`)
      .send({ taxId: '501442600', contactEmail: 'second@example.com' })
      .expect(201);

    const res = await request(app)
      .put('/promoters/me')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '501442600', contactEmail: 'first@example.com' });

    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:tax-id-already-registered',
      status: 409,
      title: 'Conflict',
      instance: '/promoters/me',
    });
  });

  it("returns 200 to Group 3's billing service on the internal listener", async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ taxId: '123456789' });
  });

  it('returns 403 to any other service', async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'events');

    expect(res.status).toBe(403);
  });

  it('ignores X-Service-Name on the public listener (401)', async () => {
    const app = buildTestApp('public');

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(401);
  });

  it('returns 401 problem+json when X-User-Id header is missing', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .put('/promoters/me')
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' });

    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      status: 401,
      title: 'Unauthorized',
      instance: '/promoters/me',
    });
  });
});

describe('GET /promoters/:promoterId', () => {
  it('returns 200 with contactEmail only when the promoter exists', async () => {
    const app = buildTestApp();
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'other-user' })}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ contactEmail: 'promoter@example.com' });
  });

  it('returns 404 problem+json when the promoter does not exist', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .get('/promoters/missing-id')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`);

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:promoter-not-found',
      status: 404,
      title: 'Not Found',
      instance: '/promoters/missing-id',
    });
  });

  it('returns 401 problem+json without a token on the public listener, even with X-Service-Name', async () => {
    const app = buildTestApp();

    const res = await request(app).get('/promoters/user-123').set('X-Service-Name', 'events');

    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('internal listener: a calling service gets 200 for a promoter and 404 otherwise (createEvent check)', async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const found = await request(app).get('/promoters/user-123').set('X-Service-Name', 'events');
    expect(found.status).toBe(200);
    expect(found.body).toEqual({ contactEmail: 'promoter@example.com' });

    const missing = await request(app).get('/promoters/other').set('X-Service-Name', 'events');
    expect(missing.status).toBe(404);
  });
});

describe('GET /promoters/:promoterId/tax-id', () => {
  it('returns 200 with taxId when called by the owner', async () => {
    const app = buildTestApp();
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ taxId: '123456789' });
  });

  it('returns 403 problem+json when called by a different user', async () => {
    const app = buildTestApp();
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'other-user' })}`);

    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:tax-id-access-denied',
      status: 403,
      title: 'Forbidden',
      instance: '/promoters/user-123/tax-id',
    });
  });

  it('returns 404 problem+json when owner requests non-existent promoter', async () => {
    const app = buildTestApp();

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`);

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'urn:problem-type:promoter-not-found',
      status: 404,
      title: 'Not Found',
      instance: '/promoters/user-123/tax-id',
    });
  });

  it("returns 200 to Group 3's billing service on the internal listener", async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ taxId: '123456789' });
  });

  it('returns 403 to any other service', async () => {
    const app = buildTestApp('internal');
    await request(app)
      .post('/promoters')
      .set('Authorization', `Bearer ${await issuer.sign({ sub: 'user-123' })}`)
      .send({ taxId: '123456789', contactEmail: 'promoter@example.com' })
      .expect(201);

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'events');

    expect(res.status).toBe(403);
  });

  it('ignores X-Service-Name on the public listener (401)', async () => {
    const app = buildTestApp('public');

    const res = await request(app)
      .get('/promoters/user-123/tax-id')
      .set('X-Service-Name', 'tickets');

    expect(res.status).toBe(401);
  });

  it('returns 401 problem+json when X-User-Id header is missing', async () => {
    const app = buildTestApp();

    const res = await request(app).get('/promoters/user-123/tax-id');

    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });
});
