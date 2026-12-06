import type { Response } from 'express';

/** Sends an RFC 9457 problem document. `type` is `<typeBase>/<code>`. */
export function sendProblem(
  res: Response,
  status: number,
  typeBase: string,
  code: string,
  title: string,
  detail?: string,
): void {
  res
    .status(status)
    .type('application/problem+json')
    .send({ type: `${typeBase}/${code}`, title, status, ...(detail ? { detail } : {}) });
}
