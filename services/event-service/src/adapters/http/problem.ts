import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import {
  ConcurrencyConflictError,
  DependencyUnavailableError,
  PlacesRefusedError,
} from '../../application/errors.js';
import { DomainError, type DomainErrorKind } from '../../domain/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { Logger } from '../../shared/logger.js';

export interface FieldError {
  path: string;
  message: string;
}

export interface ProblemOptions {
  status: number;
  title: string;
  detail?: string | undefined;
  type?: string | undefined;
  /** Validation failures, one per field. */
  errors?: FieldError[] | undefined;
}

/** RFC 9457 problem details. Throw (or pass to next) from any route. */
export class HttpProblem extends Error implements ProblemOptions {
  readonly status: number;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly type?: string | undefined;
  readonly errors?: FieldError[] | undefined;

  constructor(opts: ProblemOptions) {
    super(opts.detail ?? opts.title);
    this.name = 'HttpProblem';
    this.status = opts.status;
    this.title = opts.title;
    this.detail = opts.detail;
    this.type = opts.type;
    this.errors = opts.errors;
  }
}

/** Problem `type` for an error with a stable code. */
export const problemType = (code: string): string => `urn:group2:problem:${code}`;

const STATUS_BY_KIND: Record<DomainErrorKind, number> = {
  validation: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

export function problem(req: Request, res: Response, opts: ProblemOptions): void {
  res
    .status(opts.status)
    .type('application/problem+json')
    .send({
      type: opts.type ?? 'about:blank',
      title: opts.title,
      status: opts.status,
      detail: opts.detail,
      instance: req.originalUrl,
      requestId: res.locals['requestId'] as string | undefined,
      errors: opts.errors,
    });
}

export const notFoundHandler: RequestHandler = (req, res) => {
  problem(req, res, {
    status: 404,
    title: 'Not Found',
    detail: `No route for ${req.method} ${req.path}`,
  });
};

function clientErrorStatus(err: unknown): number | undefined {
  if (err instanceof Error && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) return status;
  }
  return undefined;
}

/** Domain and application errors with a known meaning; undefined for anything else. */
function knownProblem(err: unknown): ProblemOptions | undefined {
  if (err instanceof HttpProblem) return err;
  if (err instanceof DomainError) {
    const status = STATUS_BY_KIND[err.kind];
    return {
      status,
      title: STATUS_CODES[status]!,
      detail: err.message,
      type: problemType(err.code),
    };
  }
  if (err instanceof ConcurrencyConflictError) {
    return { status: 409, title: 'Conflict', detail: err.message, type: problemType(err.code) };
  }
  if (err instanceof DependencyUnavailableError) {
    return {
      status: 503,
      title: 'Service Unavailable',
      detail: err.message,
      type: problemType(err.code),
    };
  }
  if (err instanceof PlacesRefusedError) {
    const status = err.kind === 'conflict' ? 409 : 422;
    return {
      status,
      title: STATUS_CODES[status]!,
      detail: err.message,
      type: problemType(err.code),
    };
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // Unique constraint (e.g. a booking id already held by another event): the client can act on it.
    if (err.code === 'P2002') {
      return {
        status: 409,
        title: 'Conflict',
        detail: 'The resource already exists',
        type: problemType('already-exists'),
      };
    }
    // The transaction could not start in time or timed out (pool saturated): retry later.
    if (err.code === 'P2028') {
      return {
        status: 503,
        title: 'Service Unavailable',
        detail: 'The database is busy; retry later',
        type: problemType('database-busy'),
      };
    }
  }
  const status = clientErrorStatus(err);
  if (status !== undefined) {
    // body-parser errors (invalid JSON, payload too large, ...) carry a 4xx status.
    return {
      status,
      title: STATUS_CODES[status] ?? 'Bad Request',
      detail: err instanceof SyntaxError ? 'Malformed JSON body' : undefined,
    };
  }
  return undefined;
}

export function errorHandler(logger: Logger, exposeErrors = false): ErrorRequestHandler {
  // Express identifies error middleware by its 4 parameters.
  return (err: unknown, req, res, _next) => {
    if (res.headersSent) {
      req.socket.destroy();
      return;
    }
    const known = knownProblem(err);
    if (known) {
      if (err instanceof DependencyUnavailableError) {
        // The client already logged the cause; record which dependency failed this request.
        logger.warn(
          { dependency: err.dependency, requestId: res.locals['requestId'] },
          'dependency unavailable',
        );
      }
      problem(req, res, known);
      return;
    }
    logger.error({ err, requestId: res.locals['requestId'] }, 'unhandled error');
    problem(req, res, {
      status: 500,
      title: 'Internal Server Error',
      detail: exposeErrors && err instanceof Error ? err.message : undefined,
    });
  };
}
