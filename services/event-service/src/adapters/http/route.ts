import type { Request, RequestHandler, Response } from 'express';
import { z, type ZodType } from 'zod';
import { requireCaller, requireService, requireUser } from './auth.js';
import { problemSchema } from './openapi-components.js';
import { input, validate } from './validate.js';

export type RouteAuth = 'public' | 'user' | 'caller' | { services: readonly string[] };

export type ResponseSpec = {
  description: string;
  content?: { mediaType: string; schema: ZodType };
};

export interface RouteDefinition<
  B extends ZodType = ZodType,
  P extends ZodType = ZodType,
  Q extends ZodType = ZodType,
> {
  operationId: string;
  method: 'get' | 'post' | 'put' | 'delete';
  /** Express style (`/events/:eventId`). */
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  auth: RouteAuth;
  callsOtherServices?: boolean;
  request?: { body?: B; params?: P; query?: Q };
  responses: Record<number, ResponseSpec>;
}

const pathParams = (path: string): string[] =>
  [...path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);

/** Identity function that infers the schemas and rejects an inconsistent definition. */
export function defineRoute<B extends ZodType, P extends ZodType, Q extends ZodType>(
  def: RouteDefinition<B, P, Q>,
): RouteDefinition<B, P, Q> {
  if (!def.operationId) throw new Error(`Route ${def.method} ${def.path} has no operationId`);
  const names = pathParams(def.path);
  if (names.length > 0) {
    const params = def.request?.params;
    if (!params) throw new Error(`Route ${def.operationId} has path params but no params schema`);
    const keys = params instanceof z.ZodObject ? Object.keys(params.shape) : names;
    for (const name of names) {
      if (!keys.includes(name)) {
        throw new Error(
          `Route ${def.operationId}: path param "${name}" is not in the params schema`,
        );
      }
    }
  }
  return def;
}

export const jsonResponse = (schema: ZodType, description: string): ResponseSpec => ({
  description,
  content: { mediaType: 'application/json', schema },
});

export const problemResponse = (description: string): ResponseSpec => ({
  description,
  content: { mediaType: 'application/problem+json', schema: problemSchema },
});

type Part<S> = S extends ZodType ? z.output<S> : undefined;

export type RouteInput<R> = R extends RouteDefinition
  ? {
      body: Part<NonNullable<R['request']>['body']>;
      params: Part<NonNullable<R['request']>['params']>;
      query: Part<NonNullable<R['request']>['query']>;
    }
  : never;

export type RouteHandler<R> = (input: RouteInput<R>, res: Response, req: Request) => unknown;

export interface BoundRoute {
  definition: RouteDefinition;
  handler: RequestHandler[];
}

function guard(auth: RouteAuth): RequestHandler[] {
  if (auth === 'public') return [];
  if (auth === 'user') return [requireUser];
  if (auth === 'caller') return [requireCaller];
  return [requireService(...auth.services)];
}

/** Attaches the handler to its definition: auth guard, validation, then the handler with parsed input. */
export function bind<R extends RouteDefinition>(
  definition: R,
  handler: RouteHandler<R>,
): BoundRoute {
  const wrapper: RequestHandler = async (req, res) => {
    await handler(input(res) as RouteInput<R>, res, req);
  };
  return {
    definition,
    handler: [...guard(definition.auth), validate(definition.request ?? {}), wrapper],
  };
}

/** `/events/:id` → `/events/{id}`. */
export const toOpenApiPath = (path: string): string => path.replace(/:(\w+)/g, '{$1}');
