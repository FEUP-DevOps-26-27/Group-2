import { z } from 'zod';

/** One invalid field of a rejected request (mirrors `FieldError` in problem.ts). */
export const fieldErrorSchema = z
  .object({
    path: z.string().meta({ example: 'body.title' }),
    message: z.string().meta({ example: 'Too small: expected string to have >=1 characters' }),
  })
  .meta({ id: 'FieldError' });

/** RFC 9457 problem details (mirrors `problem()` in problem.ts). */
export const problemSchema = z
  .object({
    type: z.string().meta({ example: 'about:blank' }),
    title: z.string(),
    status: z.int(),
    detail: z.string().optional(),
    instance: z.string(),
    requestId: z.string().optional(),
    errors: z.array(fieldErrorSchema).optional(),
  })
  .meta({ id: 'Problem' });

export const HEADER_DESCRIPTIONS: Record<'bearer' | 'serviceName' | 'requestId', string> = {
  bearer:
    "RS256 token issued by Group 4's Users service, verified by this service: signature (JWKS of the issuer), `iss`, `aud` (`dcn-event-platform`) and `exp`. The roles come from its `roles` claim.",
  serviceName:
    'Name of the calling service (for example `tickets`). Accepted only on the internal listener, which is not reachable from the internet; ignored on the public one.',
  requestId: 'Correlation id of the request; generated when the caller does not send one.',
};
