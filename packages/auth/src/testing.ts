import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from 'jose';
import { JWT_AUDIENCE } from './verifier.js';

// Not production code: a throwaway issuer for tests and for the mocks (local stand-in for
// Group 4's Users service). Keys live in memory only.

export interface TestIssuer {
  jwks: JSONWebKeySet;
  /** The public keys as the verifier consumes them (no HTTP). */
  keys: JWTVerifyGetKey;
  sign(claims: SignOptions): Promise<string>;
}

export interface SignOptions {
  /** Omit to issue a token without `sub`. */
  sub?: string;
  roles?: readonly string[] | string;
  /** jose time span ("1h", "-1m" for an expired token) or epoch seconds; null omits `exp`. Default 1h. */
  expiresIn?: string | number | null;
  audience?: string;
  issuer?: string;
}

export async function createTestIssuer(options: {
  issuer: string;
  audience?: string;
}): Promise<TestIssuer> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const kid = crypto.randomUUID();
  const jwks: JSONWebKeySet = {
    keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }],
  };
  return {
    jwks,
    keys: createLocalJWKSet(jwks),
    async sign({ sub, roles = [], expiresIn = '1h', audience, issuer }) {
      const jwt = new SignJWT({ roles: typeof roles === 'string' ? roles : roles.join(',') })
        .setProtectedHeader({ alg: 'RS256', kid })
        .setIssuer(issuer ?? options.issuer)
        .setAudience(audience ?? options.audience ?? JWT_AUDIENCE)
        .setIssuedAt();
      if (expiresIn !== null) jwt.setExpirationTime(expiresIn);
      if (sub !== undefined) jwt.setSubject(sub);
      return jwt.sign(privateKey);
    },
  };
}
