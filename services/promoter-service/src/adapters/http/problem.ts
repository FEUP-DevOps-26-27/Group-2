import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { DomainError, type DomainErrorKind } from '../../domain/errors.js';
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
      requestId: res.locals.requestId as string | undefined,
      ...(opts.errors ? { errors: opts.errors } : {}),
    });
}

export const notFoundHandler: RequestHandler = (req, res) => {
  problem(req, res, {
    status: 404,
    title: 'Not Found',
    detail: `No route for ${req.method} ${req.path}`,
  });
};

const DOMAIN_ERROR_STATUS: Record<DomainErrorKind, number> = {
  validation: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

function clientErrorStatus(err: unknown): number | undefined {
  if (err instanceof Error && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) return status;
  }
  return undefined;
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  // Express identifies error middleware by its 4 parameters.
  return (err: unknown, req, res, _next) => {
    if (res.headersSent) {
      req.socket.destroy();
      return;
    }
    if (err instanceof HttpProblem) {
      problem(req, res, err);
      return;
    }
    if (err instanceof DomainError) {
      const status = DOMAIN_ERROR_STATUS[err.kind];
      problem(req, res, {
        status,
        title: STATUS_CODES[status] ?? 'Error',
        detail: err.message,
        type: `urn:problem-type:${err.code}`,
      });
      return;
    }
    // body-parser errors (invalid JSON, payload too large, ...) carry a 4xx status.
    const status = clientErrorStatus(err);
    if (status !== undefined) {
      problem(req, res, {
        status,
        title: STATUS_CODES[status] ?? 'Bad Request',
        detail: err instanceof SyntaxError ? 'Malformed JSON body' : undefined,
      });
      return;
    }
    logger.error({ err, requestId: res.locals.requestId }, 'unhandled error');
    const detail = err instanceof Error ? err.message : String(err);
    problem(req, res, {
      status: 500,
      title: 'Internal Server Error',
      detail: process.env.NODE_ENV === 'production' ? undefined : detail,
    });
  };
}

export const problemType = (code: string): string => `urn:problem-type:${code}`;
