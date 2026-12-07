import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  identity,
  requireCaller,
  requireService,
  requireUser,
} from '../../../src/adapters/http/auth.js';
import { appWith, rawRoute } from '../../support/raw-routes.js';

const app = appWith(
  { logger: pino({ level: 'silent' }) },
  rawRoute('get', '/user', requireUser, (_req, res) => {
    res.json(identity(res));
  }),
  rawRoute('get', '/reviews-only', requireService('reviews'), (_req, res) => {
    res.json(identity(res));
  }),
  rawRoute('get', '/anyone', requireCaller, (_req, res) => {
    res.json(identity(res));
  }),
  rawRoute('get', '/public', (_req, res) => {
    res.json(identity(res));
  }),
);

describe('caller rules', () => {
  it('requireUser: 401 problem+json without X-User-Id', async () => {
    const res = await request(app).get('/user');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
  });

  it('requireUser: a blank X-User-Id counts as missing', async () => {
    expect((await request(app).get('/user').set('X-User-Id', '   ')).status).toBe(401);
  });

  it('requireUser: passes the user id on', async () => {
    const res = await request(app).get('/user').set('X-User-Id', 'u1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: 'u1' });
  });

  it('requireService: 200 for an allowed service, 403 for another, 401 for none', async () => {
    expect((await request(app).get('/reviews-only').set('X-Service-Name', 'reviews')).status).toBe(
      200,
    );
    expect((await request(app).get('/reviews-only').set('X-Service-Name', 'tickets')).status).toBe(
      403,
    );
    expect((await request(app).get('/reviews-only').set('X-User-Id', 'u1')).status).toBe(401);
  });

  it('requireCaller: accepts a user or a service, 401 for neither', async () => {
    expect((await request(app).get('/anyone').set('X-User-Id', 'u1')).status).toBe(200);
    expect((await request(app).get('/anyone').set('X-Service-Name', 'tickets')).status).toBe(200);
    expect((await request(app).get('/anyone')).status).toBe(401);
  });

  it('public routes see the identity when present and an empty one otherwise', async () => {
    expect((await request(app).get('/public')).body).toEqual({});
    expect((await request(app).get('/public').set('X-User-Id', 'u1')).body).toEqual({
      userId: 'u1',
    });
  });
});
