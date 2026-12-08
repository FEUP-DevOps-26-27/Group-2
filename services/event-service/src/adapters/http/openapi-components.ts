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

const TRUSTED =
  'A trusted header, not a secret: the service must be reachable only through the Gateway (ADR 0004).';

export const HEADER_DESCRIPTIONS: Record<'userId' | 'serviceName' | 'requestId', string> = {
  userId: `Identity of the end user, set by the Group 4 API Gateway after authenticating them. ${TRUSTED}`,
  serviceName: `Name of the calling service, set by services calling this one. ${TRUSTED}`,
  requestId: 'Correlation id of the request; generated when the caller does not send one.',
};
