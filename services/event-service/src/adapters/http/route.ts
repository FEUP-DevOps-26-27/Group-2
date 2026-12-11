import type { Request, RequestHandler, Response } from 'express';
import type { z, ZodObject, ZodType } from 'zod';
import type { Role } from '@group2/auth';
import { requireCaller, requireRoles, requireService, requireUser } from './auth.js';
import { problemSchema } from './openapi-components.js';
import { input, validate } from './validate.js';

/**
 * Who may call a route. `user`: any valid token. `caller`: a user token, or a service name on the
 * internal listener. `roles`: a token holding at least one of them. `services`: only those services,
 * mounted on the internal listener alone.
 */
export type RouteAuth =
  'public' | 'user' | 'caller' | { roles: readonly Role[] } | { services: readonly string[] };

/** Service-only routes are not mounted on the public listener (404 there). */
export const isServiceOnly = (auth: RouteAuth): auth is { services: readonly string[] } =>
  typeof auth === 'object' && 'services' in auth;

export interface ResponseSpec<S extends ZodType = ZodType, M extends string = string> {
  description: string;
  content?: { mediaType: M; schema: S };
}

/** Any `z.object(...)`, whatever its unknown-key mode (strip, strict, loose). */
type ObjectSchema = ZodObject<z.core.$ZodShape, z.core.$ZodObjectConfig>;

/** The request parts a route validates. Params and query are objects (one key per parameter). */
export interface RouteRequest {
  body?: ZodType;
  params?: ObjectSchema;
  query?: ObjectSchema;
}

export type RouteResponses = Readonly<Record<number, ResponseSpec>>;

export interface RouteDefinition<
  Req extends RouteRequest = RouteRequest,
  Res extends RouteResponses = RouteResponses,
> {
  operationId: string;
  method: 'get' | 'post' | 'put' | 'delete';
  /** Express style (`/events/:eventId`). */
  path: string;
  summary: string;
  description?: string;
  tags: readonly string[];
  auth: RouteAuth;
  callsOtherServices?: boolean;
  request?: Req;
  responses: Res;
}

const pathParams = (path: string): string[] =>
  [...path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);

/**
 * Identity function that infers the schemas and rejects an inconsistent definition. With no
 * `request`, `Req` falls back to its default: every part is `undefined` in the handler.
 */
export function defineRoute<
  const Req extends RouteRequest = Record<never, never>,
  const Res extends RouteResponses = RouteResponses,
>(def: RouteDefinition<Req, Res>): RouteDefinition<Req, Res> {
  if (!def.operationId) throw new Error(`Route ${def.method} ${def.path} has no operationId`);
  const names = pathParams(def.path).sort();
  const params = def.request?.params;
  if (names.length > 0 && !params) {
    throw new Error(`Route ${def.operationId} has path params but no params schema`);
  }
  const keys = params ? Object.keys(params.shape).sort() : [];
  if (params && names.join() !== keys.join()) {
    throw new Error(
      `Route ${def.operationId}: params schema keys [${keys.join(', ')}] must equal the path params [${names.join(', ')}]`,
    );
  }
  return def;
}

export const jsonResponse = <S extends ZodType>(
  schema: S,
  description: string,
): ResponseSpec<S, 'application/json'> => ({
  description,
  content: { mediaType: 'application/json', schema },
});

export const problemResponse = (
  description: string,
): ResponseSpec<typeof problemSchema, 'application/problem+json'> => ({
  description,
  content: { mediaType: 'application/problem+json', schema: problemSchema },
});

type Part<Req, K extends keyof RouteRequest> = Req extends { [P in K]: infer S extends ZodType }
  ? z.output<S>
  : undefined;

/** Parsed request parts: declared ones are their schema's output, undeclared ones `undefined`. */
export type RouteInput<R> =
  R extends RouteDefinition<infer Req, RouteResponses>
    ? { body: Part<Req, 'body'>; params: Part<Req, 'params'>; query: Part<Req, 'query'> }
    : never;

type JsonBodies<Res> = {
  [K in keyof Res]: Res[K] extends {
    content?: { mediaType: 'application/json'; schema: infer S extends ZodType };
  }
    ? z.output<S>
    : never;
}[keyof Res];

/** Union of the declared JSON response bodies; `unknown` when the route declares none. */
export type ResponseBody<R> =
  R extends RouteDefinition<RouteRequest, infer Res>
    ? [JsonBodies<Res>] extends [never]
      ? unknown
      : JsonBodies<Res>
    : unknown;

export type RouteHandler<R> = (
  input: RouteInput<R>,
  res: Response<ResponseBody<R>>,
  req: Request,
) => unknown;

export interface BoundRoute {
  definition: RouteDefinition;
  handler: RequestHandler[];
}

function guard(auth: RouteAuth): RequestHandler[] {
  if (auth === 'public') return [];
  if (auth === 'user') return [requireUser];
  if (auth === 'caller') return [requireCaller];
  if ('roles' in auth) return [requireRoles(...auth.roles)];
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
