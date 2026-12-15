import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { InvalidTokenError } from '@group2/auth';
import { createTestIssuer } from '@group2/auth/testing';
import { identity } from '../../../src/adapters/http/auth.js';
import { RequestContext } from '../../../src/adapters/http/request-context.js';
import { createApp } from '../../../src/adapters/http/app.js';
import { bind, defineRoute, type RouteAuth } from '../../../src/adapters/http/route.js';
import { asUser, testVerifier, tokenFor } from '../../support/auth.js';

const route = (path: string, auth: RouteAuth) =>
  bind(
    defineRoute({
      operationId: path.slice(1),
      method: 'get',
      path,
      summary: path,
      tags: ['test'],
      auth,
      responses: { 200: { description: 'ok' } },
    }),
    (_input, res) => {
      res.json(identity(res));
    },
  );

const routes = [
  route('/open', 'public'),
  route('/user', 'user'),
  route('/promoters', { roles: ['promoter'] }),
  route('/staff', { roles: ['admin', 'venue-manager'] }),
  route('/anyone', 'caller'),
  route('/reviews-only', { services: ['reviews'] }),
];
const warn = vi.fn();
const logger = Object.assign(pino({ level: 'silent' }), { warn });
const appFor = (listener: 'public' | 'internal') =>
  createApp({
    logger,
    routes,
    documentedRoutes: routes.map((r) => r.definition),
    listener,
    verifier: testVerifier,
  });
const publicApp = appFor('public');
const internalApp = appFor('internal');

const WWW_AUTHENTICATE = 'www-authenticate';

describe('identify and the caller guards', () => {
  describe('without a token', () => {
    it('lets a public route through with an empty identity', async () => {
      const res = await request(publicApp).get('/open');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ roles: [] });
    });

    it.each(['/user', '/promoters', '/anyone'])(
      '%s: 401 problem+json challenging for a bearer token',
      async (path) => {
        const res = await request(publicApp).get(path);
        expect(res.status).toBe(401);
        expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
        expect(res.headers[WWW_AUTHENTICATE]).toBe('Bearer');
        expect(res.body.type).toBe('urn:group2:problem:unauthenticated');
      },
    );

    it('treats a blank Authorization header as no token', async () => {
      expect((await request(publicApp).get('/open').set('Authorization', '  ')).status).toBe(200);
      expect((await request(publicApp).get('/user').set('Authorization', '  ')).status).toBe(401);
    });
  });

  describe('with a bad token', () => {
    const expectInvalid = (res: request.Response) => {
      expect(res.status).toBe(401);
      expect(res.headers[WWW_AUTHENTICATE]).toBe('Bearer error="invalid_token"');
      expect(res.body.type).toBe('urn:group2:problem:invalid-token');
    };

    it('rejects an expired token on a route that needs a caller', async () => {
      const token = await tokenFor('u1', ['promoter'], { expiresIn: '-1m' });
      for (const path of ['/user', '/promoters', '/anyone']) {
        expectInvalid(await request(publicApp).get(path).set('Authorization', `Bearer ${token}`));
      }
    });

    // #87: a stale token in the browser must not hide public data.
    it('serves a public route as anonymous with an expired, foreign or garbage token', async () => {
      const expired = await tokenFor('u1', ['promoter'], { expiresIn: '-1m' });
      const other = await createTestIssuer({ issuer: 'https://users.test' });
      const foreign = await other.sign({ sub: 'u1', roles: ['promoter'] });
      for (const header of [
        `Bearer ${expired}`,
        `Bearer ${foreign}`,
        'Bearer nonsense',
        'Basic dTE6cHc=',
        'Bearer',
      ]) {
        const res = await request(publicApp).get('/open').set('Authorization', header);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ roles: [] });
        expect(res.headers[WWW_AUTHENTICATE]).toBeUndefined();
      }
    });

    it('internal: a bad token is refused even with a service name', async () => {
      const token = await tokenFor('u1', ['promoter'], { expiresIn: '-1m' });
      for (const path of ['/anyone', '/reviews-only']) {
        expectInvalid(
          await request(internalApp)
            .get(path)
            .set('Authorization', `Bearer ${token}`)
            .set('X-Service-Name', 'reviews'),
        );
      }
    });

    it('rejects a token signed by someone else', async () => {
      const other = await createTestIssuer({ issuer: 'https://users.test' });
      const token = await other.sign({ sub: 'u1', roles: ['promoter'] });
      expectInvalid(await request(publicApp).get('/user').set('Authorization', `Bearer ${token}`));
    });

    it('rejects garbage, another scheme and a bare Bearer', async () => {
      for (const header of ['Bearer nonsense', 'Basic dTE6cHc=', 'Bearer']) {
        expectInvalid(await request(publicApp).get('/user').set('Authorization', header));
      }
    });

    it('never echoes the token', async () => {
      const token = await tokenFor('u1', ['promoter'], { expiresIn: '-1m' });
      const res = await request(publicApp).get('/user').set('Authorization', `Bearer ${token}`);
      expect(JSON.stringify(res.body)).not.toContain(token);
    });
  });

  describe('roles', () => {
    it('lets a token with the role through and shows who it is', async () => {
      const res = await request(publicApp)
        .get('/promoters')
        .set(await asUser('u1', ['promoter']));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ userId: 'u1', roles: ['promoter'] });
    });

    it('403 forbidden-role for a client, naming the role', async () => {
      const res = await request(publicApp)
        .get('/promoters')
        .set(await asUser('u1', ['client']));
      expect(res.status).toBe(403);
      expect(res.body.type).toBe('urn:group2:problem:forbidden-role');
      expect(res.body.detail).toBe('Requires the role: promoter');
    });

    it('403 for a token with no roles at all', async () => {
      const res = await request(publicApp)
        .get('/promoters')
        .set(await asUser('u1', []));
      expect(res.status).toBe(403);
    });

    it('accepts any one of several roles and names them all otherwise', async () => {
      expect(
        (
          await request(publicApp)
            .get('/staff')
            .set(await asUser('u', ['admin']))
        ).status,
      ).toBe(200);
      const refused = await request(publicApp)
        .get('/staff')
        .set(await asUser('u', ['promoter']));
      expect(refused.status).toBe(403);
      expect(refused.body.detail).toBe('Requires one of the roles: admin, venue-manager');
    });

    it('any valid token passes a user route, whatever its roles', async () => {
      expect(
        (
          await request(publicApp)
            .get('/user')
            .set(await asUser('u', []))
        ).status,
      ).toBe(200);
    });
  });

  describe('forged identity headers', () => {
    it('X-User-Id and X-User-Roles without a token do not authenticate', async () => {
      const res = await request(publicApp)
        .get('/promoters')
        .set('X-User-Id', 'u1')
        .set('X-User-Roles', 'promoter');
      expect(res.status).toBe(401);
    });

    it('X-User-Roles cannot add roles to a token', async () => {
      const res = await request(publicApp)
        .get('/promoters')
        .set(await asUser('u1', ['client']))
        .set('X-User-Roles', 'promoter');
      expect(res.status).toBe(403);
    });

    it('X-User-Id that differs from the token is ignored and logged without the token', async () => {
      warn.mockClear();
      const headers = await asUser('real-user');
      const res = await request(publicApp)
        .get('/user')
        .set(headers)
        .set('X-User-Id', 'someone-else');
      expect(res.body.userId).toBe('real-user');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(headers['Authorization']!.slice(7));
    });

    it('X-User-Id that matches the token is not a warning', async () => {
      warn.mockClear();
      await request(publicApp)
        .get('/user')
        .set(await asUser('u1'))
        .set('X-User-Id', 'u1');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('services and the two listeners', () => {
    it('public: X-Service-Name is ignored', async () => {
      const res = await request(publicApp).get('/anyone').set('X-Service-Name', 'tickets');
      expect(res.status).toBe(401);
    });

    it('internal: X-Service-Name identifies a service on a caller route', async () => {
      const res = await request(internalApp).get('/anyone').set('X-Service-Name', 'tickets');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ roles: [], serviceName: 'tickets' });
    });

    it('internal: a bearer token works too', async () => {
      expect(
        (
          await request(internalApp)
            .get('/promoters')
            .set(await asUser('u1'))
        ).status,
      ).toBe(200);
    });

    it('internal: a service name does not satisfy a role route', async () => {
      expect(
        (await request(internalApp).get('/promoters').set('X-Service-Name', 'reviews')).status,
      ).toBe(401);
    });

    it('service-only routes answer 404 on the public listener', async () => {
      const res = await request(publicApp).get('/reviews-only').set('X-Service-Name', 'reviews');
      expect(res.status).toBe(404);
    });

    it('internal: 200 for an allowed service, 403 for another, 401 for none', async () => {
      const get = () => request(internalApp).get('/reviews-only');
      expect((await get().set('X-Service-Name', 'reviews')).status).toBe(200);
      const other = await get().set('X-Service-Name', 'tickets');
      expect(other.status).toBe(403);
      expect(other.body.type).toBe('urn:group2:problem:forbidden-service');
      expect((await get().set(await asUser('u1'))).status).toBe(401);
    });

    it('both listeners serve the platform routes', async () => {
      for (const app of [publicApp, internalApp]) {
        expect((await request(app).get('/health/live')).status).toBe(200);
        expect((await request(app).get('/openapi.json')).status).toBe(200);
      }
    });

    it('documents the service routes on the public listener too (one document)', async () => {
      const doc = (await request(publicApp).get('/openapi.json')).body;
      expect(Object.keys(doc.paths)).toContain('/reviews-only');
    });
  });

  describe('when the signing keys cannot be fetched', () => {
    const app = createApp({
      logger,
      routes,
      documentedRoutes: routes.map((r) => r.definition),
      verifier: { verify: () => Promise.reject(new InvalidTokenError('keys-unavailable')) },
    });

    it('503 on a route that needs a caller: the dependency is down, not the token', async () => {
      for (const path of ['/user', '/promoters', '/anyone']) {
        const res = await request(app)
          .get(path)
          .set(await asUser('u1'));
        expect(res.status).toBe(503);
        expect(res.body.type).toBe('urn:group2:problem:token-keys-unavailable');
        expect(res.headers[WWW_AUTHENTICATE]).toBeUndefined();
      }
    });

    it('a public route is still served, as anonymous (#87)', async () => {
      const res = await request(app)
        .get('/open')
        .set(await asUser('u1', ['promoter']));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ roles: [] });
    });
  });

  it('an unexpected verifier failure is a 500, not a 401', async () => {
    const app = createApp({
      logger,
      routes,
      documentedRoutes: routes.map((r) => r.definition),
      verifier: { verify: () => Promise.reject(new Error('boom')) },
    });
    const res = await request(app)
      .get('/user')
      .set(await asUser('u1'));
    expect(res.status).toBe(500);
  });

  it('without a verifier every token is refused on a route that needs a caller', async () => {
    const app = createApp({ logger, routes, documentedRoutes: routes.map((r) => r.definition) });
    const headers = await asUser('u1', ['promoter']);
    expect((await request(app).get('/user').set(headers)).status).toBe(401);
    // Platform routes are public: a token they cannot verify does not matter (#87).
    expect((await request(app).get('/health/live').set(headers)).status).toBe(200);
  });
});

describe('identify and the request context', () => {
  const contextRoute = bind(
    defineRoute({
      operationId: 'context',
      method: 'get',
      path: '/context',
      summary: 'context',
      tags: ['test'],
      auth: 'public',
      responses: { 200: { description: 'ok' } },
    }),
    (_input, res) => {
      res.json({ authorization: RequestContext.current()?.authorization ?? null });
    },
  );
  const app = createApp({
    logger: pino({ level: 'silent' }),
    routes: [contextRoute],
    documentedRoutes: [contextRoute.definition],
    listener: 'public',
    verifier: testVerifier,
  });

  it('keeps the Authorization header of a verified token, for the clients that forward it', async () => {
    const headers = await asUser('u1', ['promoter']);
    const res = await request(app).get('/context').set(headers);
    expect(res.body).toEqual({ authorization: headers['Authorization'] });
  });

  it('keeps nothing without a token or with an invalid one', async () => {
    expect((await request(app).get('/context')).body).toEqual({ authorization: null });
    // A public route with an invalid token is served as anonymous (#87); nothing is forwarded.
    const res = await request(app).get('/context').set('Authorization', 'Bearer garbage');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ authorization: null });
  });
});
