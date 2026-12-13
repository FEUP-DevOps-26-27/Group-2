import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { parseRoles } from './roles.js';

/** Fixed by the contract with Group 4: every token is issued for this audience. */
export const JWT_AUDIENCE = 'dcn-event-platform';

/** Where Users publishes its public keys, relative to the issuer URL. */
export const jwksUrlFor = (issuer: string): string =>
  `${issuer.replace(/\/+$/, '')}/.well-known/jwks.json`;

export interface VerifiedUser {
  userId: string;
  roles: string[];
}

export type InvalidTokenReason =
  | 'expired'
  | 'bad-signature'
  | 'bad-algorithm'
  | 'wrong-audience'
  | 'wrong-issuer'
  | 'malformed'
  | 'no-subject'
  | 'keys-unavailable';

/** The token cannot be trusted. `reason` is safe to log; the token itself never is. */
export class InvalidTokenError extends Error {
  constructor(
    readonly reason: InvalidTokenReason,
    options?: ErrorOptions,
  ) {
    super(`Invalid token: ${reason}`, options);
    this.name = 'InvalidTokenError';
  }
}

export interface JwtVerifierOptions {
  issuer: string;
  audience?: string;
  /** Signing keys. Defaults to the issuer's JWKS (cached, refetched when a `kid` is unknown). */
  keys?: JWTVerifyGetKey;
  /**
   * Where to fetch the keys when `keys` is not given. Defaults to `jwksUrlFor(issuer)`. For when the
   * issuer's host is not reachable from here, e.g. G4's local Gateway from inside Docker. `iss` is
   * still checked against `issuer`.
   */
  jwksUrl?: string;
}

export interface JwtVerifier {
  verify(token: string): Promise<VerifiedUser>;
}

function reasonOf(err: unknown): InvalidTokenReason {
  if (err instanceof errors.JWTExpired) return 'expired';
  if (err instanceof errors.JWTClaimValidationFailed) {
    if (err.claim === 'aud') return 'wrong-audience';
    if (err.claim === 'iss') return 'wrong-issuer';
    return 'malformed';
  }
  if (err instanceof errors.JWSSignatureVerificationFailed) return 'bad-signature';
  if (err instanceof errors.JWKSNoMatchingKey) return 'bad-signature';
  if (err instanceof errors.JOSEAlgNotAllowed) return 'bad-algorithm';
  if (err instanceof errors.JWSInvalid || err instanceof errors.JWTInvalid) return 'malformed';
  // Anything else (JWKS timeout, network failure, bad key set) means we could not get the keys.
  return 'keys-unavailable';
}

export function createJwtVerifier(options: JwtVerifierOptions): JwtVerifier {
  const { issuer, audience = JWT_AUDIENCE } = options;
  const keys = options.keys ?? createRemoteJWKSet(new URL(options.jwksUrl ?? jwksUrlFor(issuer)));
  return {
    async verify(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer,
          audience,
          algorithms: ['RS256'],
          requiredClaims: ['exp'],
        }));
      } catch (err) {
        throw new InvalidTokenError(reasonOf(err), { cause: err });
      }
      const userId = typeof payload.sub === 'string' ? payload.sub.trim() : '';
      if (!userId) throw new InvalidTokenError('no-subject');
      return { userId, roles: parseRoles(payload['roles']) };
    },
  };
}
