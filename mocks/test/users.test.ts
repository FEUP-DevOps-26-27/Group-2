import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createLocalJWKSet, type JSONWebKeySet } from 'jose';
import { describe, expect, it } from 'vitest';
import { createJwtVerifier } from '@group2/auth';
import { createMockApp } from '../src/app.js';

const ISSUER = 'http://mocks.test/users';

describe('users mock', () => {
  it('issues tokens that verify against its own JWKS', async () => {
    const app = createMockApp({ jwtIssuer: ISSUER });
    const sub = randomUUID();
    const token = await request(app)
      .post('/users/token')
      .send({ sub, roles: ['client', 'promoter'] });
    expect(token.status).toBe(200);
    expect(token.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

    const jwks = await request(app).get('/users/.well-known/jwks.json');
    expect(jwks.status).toBe(200);
    const verifier = createJwtVerifier({
      issuer: ISSUER,
      keys: createLocalJWKSet(jwks.body as JSONWebKeySet),
    });
    await expect(verifier.verify(token.body.access_token as string)).resolves.toEqual({
      userId: sub,
      roles: ['client', 'promoter'],
    });
  });

  it('picks a random user id when none is given', async () => {
    const app = createMockApp({ jwtIssuer: ISSUER });
    const [a, b] = await Promise.all(
      [1, 2].map(() =>
        request(app)
          .post('/users/token')
          .send({ roles: ['client'] }),
      ),
    );
    const jwks = (await request(app).get('/users/.well-known/jwks.json')).body as JSONWebKeySet;
    const verifier = createJwtVerifier({ issuer: ISSUER, keys: createLocalJWKSet(jwks) });
    const [ua, ub] = await Promise.all([
      verifier.verify(a!.body.access_token as string),
      verifier.verify(b!.body.access_token as string),
    ]);
    expect(ua.userId).not.toBe(ub.userId);
  });

  it('uses the default issuer when none is given', async () => {
    const app = createMockApp();
    const token = await request(app)
      .post('/users/token')
      .send({ roles: ['admin'] });
    expect(token.status).toBe(200);
    const jwks = (await request(app).get('/users/.well-known/jwks.json')).body as JSONWebKeySet;
    const verifier = createJwtVerifier({
      issuer: 'http://mocks:4000/users',
      keys: createLocalJWKSet(jwks),
    });
    await expect(verifier.verify(token.body.access_token as string)).resolves.toMatchObject({
      roles: ['admin'],
    });
  });

  it.each([
    ['no roles', {}],
    ['empty roles', { roles: [] }],
    ['unknown role', { roles: ['superuser'] }],
    ['sub is not a uuid', { sub: 'abc', roles: ['client'] }],
  ])('refuses a bad body: %s', async (_name, body) => {
    const res = await request(createMockApp()).post('/users/token').send(body);
    expect(res.status).toBe(400);
    expect(res.type).toBe('application/problem+json');
    expect(res.body.type).toBe('/problems/invalid-body');
  });

  it('does not share keys between apps', async () => {
    const one = await request(createMockApp()).get('/users/.well-known/jwks.json');
    const two = await request(createMockApp()).get('/users/.well-known/jwks.json');
    expect(one.body.keys[0].kid).not.toBe(two.body.keys[0].kid);
  });
});
