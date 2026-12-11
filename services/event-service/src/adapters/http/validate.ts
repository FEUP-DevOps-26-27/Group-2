import type { RequestHandler, Response } from 'express';
import { z, type ZodType } from 'zod';
import { HttpProblem, type FieldError } from './problem.js';

/**
 * A non-negative decimal integer from the query string ("12" → 12). Use it instead of
 * `z.coerce.number()`, which silently accepts "0x10", "1e1" or " 5 ". Add bounds with
 * `.pipe(z.number().min(1).max(100))`. (Likewise, never `z.coerce.boolean()`: it turns "false" into true.)
 */
export const queryInteger = z.string().regex(/^\d+$/, 'must be a whole number').transform(Number);

/**
 * A strict boolean from the query string ("true" → true, "false" → false). Never use
 * `z.coerce.boolean()`, which turns "false" into true.
 */
export const queryBoolean = z.enum(['true', 'false']).transform((v) => v === 'true');

interface Schemas<B, P, Q> {
  body?: ZodType<B>;
  params?: ZodType<P>;
  query?: ZodType<Q>;
}

export interface Input<B = unknown, P = unknown, Q = unknown> {
  body: B;
  params: P;
  query: Q;
}

/**
 * Parses body, params and query with Zod. Parsed (typed, coerced, defaulted) values go to
 * `input(res)`; a failure is a 400 problem with one entry per invalid field.
 */
export function validate<B = unknown, P = unknown, Q = unknown>(
  schemas: Schemas<B, P, Q>,
): RequestHandler {
  return (req, res, next) => {
    const errors: FieldError[] = [];
    const parsed: Record<string, unknown> = {};
    for (const part of ['body', 'params', 'query'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (result.success) {
        parsed[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          errors.push({
            path: [part, ...issue.path.map(String)].join('.'),
            message: issue.message,
          });
        }
      }
    }
    if (errors.length > 0) {
      throw new HttpProblem({
        status: 400,
        title: 'Bad Request',
        detail: 'Request validation failed',
        errors,
      });
    }
    res.locals['input'] = parsed;
    next();
  };
}

export function input<B = unknown, P = unknown, Q = unknown>(res: Response): Input<B, P, Q> {
  return res.locals['input'] as Input<B, P, Q>;
}
