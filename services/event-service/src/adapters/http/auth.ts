import type { RequestHandler, Response } from 'express';
import {
  bearerToken,
  InvalidTokenError,
  type InvalidTokenReason,
  type VerifiedUser,
} from '@group2/auth';
import type { Logger } from '../../shared/logger.js';
import { HttpProblem, problemType } from './problem.js';
import { RequestContext } from './request-context.js';

// Security model (ADR 0010, supersedes ADR 0004): the user's identity comes from the JWT of Group 4's
// Users service, verified here (signature, issuer, audience, expiry), never from headers. The
// service is publicly reachable, so X-User-Id and X-User-Roles are ignored. Calling services say
// who they are with X-Service-Name, honoured only on the internal listener (never published to the
// internet). Per-route rules follow spec §4.1; ownership is checked by the aggregate.

export const USER_ID_HEADER = 'X-User-Id';
export const SERVICE_NAME_HEADER = 'X-Service-Name';

/** `public` is reachable from the internet; `internal` only on the private network. */
export type Listener = 'public' | 'internal';

export interface Identity {
  userId?: string;
  roles: string[];
  serviceName?: string;
}

export interface TokenVerifier {
  verify(token: string): Promise<VerifiedUser>;
}

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const BEARER_CHALLENGE = 'Bearer';
const INVALID_TOKEN_CHALLENGE = 'Bearer error="invalid_token"';

/** Refuses every token: the safe default for an app that has no verifier (the worker). */
export const rejectAllTokens: TokenVerifier = {
  verify: () => Promise.reject(new InvalidTokenError('bad-signature')),
};

export interface IdentifyOptions {
  verifier: TokenVerifier;
  listener: Listener;
  logger: Logger;
}

/** Where `identify` records a token it could not accept, for the guards to refuse (#87). */
const TOKEN_FAILURE = 'tokenFailure';

/**
 * Reads the caller's identity on every request (mounted by createApp).
 *
 * A token that cannot be accepted (invalid, expired, or unverifiable because Users' keys cannot be
 * fetched) is not refused here: it is recorded, and the caller is anonymous. The guards of routes
 * that need a caller refuse it with 401 or 503 (`refuseRecordedToken`); public routes serve it as
 * anonymous, so a stale token in the browser never hides public data (#87).
 */
export function identify({ verifier, listener, logger }: IdentifyOptions): RequestHandler {
  return async (req, res, next) => {
    const id: Identity = { roles: [] };
    const authorization = nonEmpty(req.get('Authorization'));
    if (authorization) {
      const token = bearerToken(authorization);
      try {
        // A malformed header counts as an invalid token, not as no token.
        if (!token) throw new InvalidTokenError('malformed');
        const user = await verifier.verify(token);
        id.userId = user.userId;
        id.roles = user.roles;
        RequestContext.setAuthorization(authorization);
      } catch (err) {
        if (!(err instanceof InvalidTokenError)) throw err;
        const { reason } = err;
        if (reason === 'keys-unavailable') {
          // Users' keys cannot be fetched: our dependency is down, not the client's token wrong.
          logger.warn({ reason, requestId: res.locals['requestId'] }, 'cannot verify tokens');
        } else {
          // The reason only: the token itself is never logged.
          logger.info({ reason, requestId: res.locals['requestId'] }, 'token rejected');
        }
        res.locals[TOKEN_FAILURE] = reason;
      }
    }
    const forwardedUserId = nonEmpty(req.get(USER_ID_HEADER));
    if (forwardedUserId && forwardedUserId !== id.userId) {
      logger.warn(
        { forwardedUserId, tokenUserId: id.userId, requestId: res.locals['requestId'] },
        `${USER_ID_HEADER} does not match the token and is ignored`,
      );
    }
    const serviceName =
      listener === 'internal' ? nonEmpty(req.get(SERVICE_NAME_HEADER)) : undefined;
    if (serviceName) id.serviceName = serviceName;
    res.locals['identity'] = id;
    next();
  };
}

export function identity(res: Response): Identity {
  return (res.locals['identity'] as Identity | undefined) ?? { roles: [] };
}

/**
 * Guards call this first: a token `identify` could not accept gives 503 when Users' keys cannot be
 * fetched, and 401 invalid-token otherwise, as before #87. Public routes never call it.
 */
function refuseRecordedToken(res: Response): void {
  const reason = res.locals[TOKEN_FAILURE] as InvalidTokenReason | undefined;
  if (reason === undefined) return;
  if (reason === 'keys-unavailable') {
    throw new HttpProblem({
      status: 503,
      title: 'Service Unavailable',
      detail: 'Tokens cannot be verified right now; retry later',
      type: problemType('token-keys-unavailable'),
    });
  }
  res.set('WWW-Authenticate', INVALID_TOKEN_CHALLENGE);
  throw new HttpProblem({
    status: 401,
    title: 'Unauthorized',
    detail: 'The bearer token is invalid or expired',
    type: problemType('invalid-token'),
  });
}

function unauthorized(res: Response, detail: string): HttpProblem {
  res.set('WWW-Authenticate', BEARER_CHALLENGE);
  return new HttpProblem({
    status: 401,
    title: 'Unauthorized',
    detail,
    type: problemType('unauthenticated'),
  });
}

/** User routes: any valid token. */
export const requireUser: RequestHandler = (_req, res, next) => {
  refuseRecordedToken(res);
  if (!identity(res).userId) throw unauthorized(res, 'A bearer token is required');
  next();
};

/** User routes that need one of `allowed` among the roles of the token. */
export function requireRoles(...allowed: string[]): RequestHandler {
  return (_req, res, next) => {
    refuseRecordedToken(res);
    const { userId, roles } = identity(res);
    if (!userId) throw unauthorized(res, 'A bearer token is required');
    if (!allowed.some((role) => roles.includes(role))) {
      throw new HttpProblem({
        status: 403,
        title: 'Forbidden',
        detail:
          allowed.length === 1
            ? `Requires the role: ${allowed[0]}`
            : `Requires one of the roles: ${allowed.join(', ')}`,
        type: problemType('forbidden-role'),
      });
    }
    next();
  };
}

/** Service-only routes (internal listener): X-Service-Name must be one of `allowed`. */
export function requireService(...allowed: string[]): RequestHandler {
  return (_req, res, next) => {
    refuseRecordedToken(res);
    const { serviceName } = identity(res);
    if (!serviceName) {
      throw new HttpProblem({
        status: 401,
        title: 'Unauthorized',
        detail: `Missing ${SERVICE_NAME_HEADER}`,
        type: problemType('unauthenticated'),
      });
    }
    if (!allowed.includes(serviceName)) {
      throw new HttpProblem({
        status: 403,
        title: 'Forbidden',
        detail: `Service ${serviceName} may not call this route`,
        type: problemType('forbidden-service'),
      });
    }
    next();
  };
}

/** Routes open to any identified caller: a user token, or a service name on the internal listener. */
export const requireCaller: RequestHandler = (_req, res, next) => {
  refuseRecordedToken(res);
  const { userId, serviceName } = identity(res);
  if (!userId && !serviceName) {
    throw unauthorized(res, 'A bearer token is required');
  }
  next();
};
