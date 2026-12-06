import type { RequestHandler, Response } from 'express';
import { HttpProblem } from './problem.js';

// Security model (ADR 0004): Group 4's Gateway authenticates users and forwards X-User-Id;
// calling services identify themselves with X-Service-Name. We trust these headers and apply
// the per-route caller rules of spec §4.1. Ownership is checked by the aggregate.

export const USER_ID_HEADER = 'X-User-Id';
export const SERVICE_NAME_HEADER = 'X-Service-Name';

export interface Identity {
  userId?: string;
  serviceName?: string;
}

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/** Reads the caller's identity on every request (mounted by createApp). */
export const identify: RequestHandler = (req, res, next) => {
  const userId = nonEmpty(req.get(USER_ID_HEADER));
  const serviceName = nonEmpty(req.get(SERVICE_NAME_HEADER));
  const id: Identity = {};
  if (userId) id.userId = userId;
  if (serviceName) id.serviceName = serviceName;
  res.locals['identity'] = id;
  next();
};

export function identity(res: Response): Identity {
  return (res.locals['identity'] as Identity | undefined) ?? {};
}

const unauthorized = (detail: string) =>
  new HttpProblem({ status: 401, title: 'Unauthorized', detail });

/** User routes: X-User-Id required. */
export const requireUser: RequestHandler = (_req, res, next) => {
  if (!identity(res).userId) throw unauthorized(`Missing ${USER_ID_HEADER}`);
  next();
};

/** Service-only routes: X-Service-Name must be one of `allowed`. */
export function requireService(...allowed: string[]): RequestHandler {
  return (_req, res, next) => {
    const { serviceName } = identity(res);
    if (!serviceName) throw unauthorized(`Missing ${SERVICE_NAME_HEADER}`);
    if (!allowed.includes(serviceName)) {
      throw new HttpProblem({
        status: 403,
        title: 'Forbidden',
        detail: `Service ${serviceName} may not call this route`,
      });
    }
    next();
  };
}

/** Routes open to any identified caller, user or service. */
export const requireCaller: RequestHandler = (_req, res, next) => {
  const { userId, serviceName } = identity(res);
  if (!userId && !serviceName) {
    throw unauthorized(`Missing ${USER_ID_HEADER} or ${SERVICE_NAME_HEADER}`);
  }
  next();
};
