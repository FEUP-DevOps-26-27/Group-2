import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeAll, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { createTestIssuer, type TestIssuer } from '../src/testing.js';
import {
  createJwtVerifier,
  InvalidTokenError,
  JWT_AUDIENCE,
  type InvalidTokenReason,
  type JwtVerifier,
} from '../src/index.js';

const ISSUER = 'https://gateway.example/users';
const USER_ID = '3b241101-e2bb-4255-8caf-4136c566a962';

let issuer: TestIssuer;
let verifier: JwtVerifier;

beforeAll(async () => {
  issuer = await createTestIssuer({ issuer: ISSUER });
  verifier = createJwtVerifier({ issuer: ISSUER, keys: issuer.keys });
});

async function reasonOf(token: string): Promise<InvalidTokenReason> {
  const err = await verifier.verify(token).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(InvalidTokenError);
  return (err as InvalidTokenError).reason;
}

describe('createJwtVerifier', () => {
  it('accepts a valid token and returns the user and the roles', async () => {
    const token = await issuer.sign({ sub: USER_ID, roles: ['client', 'promoter'] });
    await expect(verifier.verify(token)).resolves.toEqual({
      userId: USER_ID,
      roles: ['client', 'promoter'],
    });
  });

  it('accepts a token without roles', async () => {
    const token = await issuer.sign({ sub: USER_ID });
    await expect(verifier.verify(token)).resolves.toEqual({ userId: USER_ID, roles: [] });
  });

  it('rejects a token signed by another issuer key', async () => {
    const other = await createTestIssuer({ issuer: ISSUER });
    expect(await reasonOf(await other.sign({ sub: USER_ID }))).toBe('bad-signature');
  });

  it('rejects another audience', async () => {
    const token = await issuer.sign({ sub: USER_ID, audience: 'someone-else' });
    expect(await reasonOf(token)).toBe('wrong-audience');
  });

  it('rejects another issuer', async () => {
    const token = await issuer.sign({ sub: USER_ID, issuer: 'https://evil.example' });
    expect(await reasonOf(token)).toBe('wrong-issuer');
  });

  it('rejects an expired token', async () => {
    const token = await issuer.sign({ sub: USER_ID, expiresIn: '-1m' });
    expect(await reasonOf(token)).toBe('expired');
  });

  it('rejects a token without exp', async () => {
    const token = await issuer.sign({ sub: USER_ID, expiresIn: null });
    expect(await reasonOf(token)).toBe('malformed');
  });

  it('rejects a token without sub', async () => {
    expect(await reasonOf(await issuer.sign({ roles: ['client'] }))).toBe('no-subject');
  });

  it('rejects a token with a blank sub', async () => {
    expect(await reasonOf(await issuer.sign({ sub: '  ' }))).toBe('no-subject');
  });

  it.each(['', 'not-a-jwt', 'a.b.c', 'aaa.bbb'])(
    'rejects the malformed token %j',
    async (token) => {
      expect(await reasonOf(token)).toBe('malformed');
    },
  );

  it('rejects an unsigned (alg none) token', async () => {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${part({ alg: 'none' })}.${part({ sub: USER_ID, iss: ISSUER })}.`;
    await expect(verifier.verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('rejects another algorithm', async () => {
    const secret = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setSubject(USER_ID)
      .setExpirationTime('1h')
      .sign(secret);
    expect(await reasonOf(token)).toBe('bad-algorithm');
  });

  it('reports unavailable keys when the JWKS cannot be fetched', async () => {
    const broken = createJwtVerifier({
      issuer: ISSUER,
      keys: () => Promise.reject(new TypeError('fetch failed')),
    });
    const token = await issuer.sign({ sub: USER_ID });
    await expect(broken.verify(token)).rejects.toMatchObject({ reason: 'keys-unavailable' });
  });

  it('defaults to the issuer JWKS (remote key set)', () => {
    expect(() => createJwtVerifier({ issuer: ISSUER })).not.toThrow();
  });

  it('fetches keys from jwksUrl when given, while still checking iss against issuer', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/keys.json') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(issuer.jwks));
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const remote = createJwtVerifier({
        issuer: 'http://localhost:8080',
        jwksUrl: `http://127.0.0.1:${port}/keys.json`,
      });
      const ok = await issuer.sign({ sub: USER_ID, issuer: 'http://localhost:8080' });
      await expect(remote.verify(ok)).resolves.toMatchObject({ userId: USER_ID });
      const other = await issuer.sign({ sub: USER_ID, issuer: 'http://other' });
      await expect(remote.verify(other)).rejects.toMatchObject({
        name: 'InvalidTokenError',
        reason: 'wrong-issuer',
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps the cause and never puts the token in the message', async () => {
    const token = await issuer.sign({ sub: USER_ID, expiresIn: '-1m' });
    const err = (await verifier.verify(token).catch((e: unknown) => e)) as InvalidTokenError;
    expect(err.cause).toBeDefined();
    expect(err.message).not.toContain(token);
  });
});
