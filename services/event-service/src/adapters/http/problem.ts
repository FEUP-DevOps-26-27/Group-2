import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import type { Logger } from '../../shared/logger.js';

export interface ProblemBody {
  type?: string | undefined;
  title: string;
  status: number;
  detail?: string | undefined;
}

/** RFC 9457 problem details. Throw (or pass to next) from any route. */
export class HttpProblem extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly type?: string | undefined;

  constructor(status: number, title: string, opts: { detail?: string; type?: string } = {}) {
    super(opts.detail ?? title);
    this.name = 'HttpProblem';
    this.status = status;
    this.title = title;
    this.detail = opts.detail;
    this.type = opts.type;
  }
}

export function sendProblem(req: Request, res: Response, body: ProblemBody): void {
  res
    .status(body.status)
    .type('application/problem+json')
    .send({
      type: body.type ?? 'about:blank',
      title: body.title,
      status: body.status,
      detail: body.detail,
      instance: req.originalUrl,
      requestId: res.locals['requestId'] as string | undefined,
    });
}

export const notFoundHandler: RequestHandler = (req, res) => {
  sendProblem(req, res, {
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

export function errorHandler(logger: Logger, exposeErrors = false): ErrorRequestHandler {
  // Express identifies error middleware by its 4 parameters.
  return (err: unknown, req, res, _next) => {
    if (err instanceof HttpProblem) {
      sendProblem(req, res, err);
      return;
    }
    // body-parser errors (invalid JSON, payload too large, ...) carry a 4xx status.
    const status = clientErrorStatus(err);
    if (status !== undefined) {
      sendProblem(req, res, {
        status,
        title: STATUS_CODES[status] ?? 'Bad Request',
        detail: err instanceof SyntaxError ? 'Malformed JSON body' : undefined,
      });
      return;
    }
    logger.error({ err, requestId: res.locals['requestId'] }, 'unhandled error');
    sendProblem(req, res, {
      status: 500,
      title: 'Internal Server Error',
      detail: exposeErrors && err instanceof Error ? err.message : undefined,
    });
  };
}
