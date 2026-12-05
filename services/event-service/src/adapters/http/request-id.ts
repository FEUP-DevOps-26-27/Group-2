import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { RequestContext } from './request-context.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Reuses the caller's X-Request-Id or generates one; exposes it as res.locals.requestId and RequestContext. */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get(REQUEST_ID_HEADER);
  const id = incoming && incoming.length > 0 ? incoming : randomUUID();
  res.locals['requestId'] = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  RequestContext.run({ requestId: id }, () => {
    next();
  });
};
