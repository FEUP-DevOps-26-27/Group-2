// Type tests (Vitest typecheck): the handler's input and response types come from the definition.
import type { Response } from 'express';
import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  bind,
  defineRoute,
  jsonResponse,
  problemResponse,
  type ResponseBody,
  type RouteHandler,
  type RouteInput,
} from '../../../src/adapters/http/route.js';
import { queryInteger } from '../../../src/adapters/http/validate.js';

const full = defineRoute({
  operationId: 'full',
  method: 'post',
  path: '/things/:thingId',
  summary: 's',
  tags: ['T'],
  auth: 'user',
  request: {
    params: z.object({ thingId: z.string() }),
    query: z.object({ page: queryInteger.optional() }),
    body: z.object({ reason: z.string(), count: z.number().default(1) }),
  },
  responses: {
    200: jsonResponse(z.object({ id: z.string() }), 'ok'),
    201: jsonResponse(z.object({ created: z.boolean() }), 'created'),
    404: problemResponse('missing'),
  },
});

const bare = defineRoute({
  operationId: 'bare',
  method: 'get',
  path: '/bare',
  summary: 's',
  tags: ['T'],
  auth: 'public',
  responses: { 204: { description: 'nothing' } },
});

const textOnly = defineRoute({
  operationId: 'text',
  method: 'get',
  path: '/text',
  summary: 's',
  tags: ['T'],
  auth: 'public',
  responses: {
    200: { description: 't', content: { mediaType: 'text/plain', schema: z.string() } },
  },
});

describe('RouteInput', () => {
  it('types each declared part as its schema output (never undefined)', () => {
    expectTypeOf<RouteInput<typeof full>>().toEqualTypeOf<{
      body: { reason: string; count: number };
      params: { thingId: string };
      query: { page?: number | undefined };
    }>();
  });

  it('types undeclared parts as undefined', () => {
    expectTypeOf<RouteInput<typeof bare>>().toEqualTypeOf<{
      body: undefined;
      params: undefined;
      query: undefined;
    }>();
    bind(bare, ({ body }) => expectTypeOf(body).toBeUndefined());
  });

  it('types only the declared part when one is given', () => {
    const onlyQuery = defineRoute({
      operationId: 'q',
      method: 'get',
      path: '/q',
      summary: 's',
      tags: ['T'],
      auth: 'public',
      request: { query: z.object({ q: z.string() }) },
      responses: { 200: { description: 'ok' } },
    });
    expectTypeOf<RouteInput<typeof onlyQuery>>().toEqualTypeOf<{
      body: undefined;
      params: undefined;
      query: { q: string };
    }>();
    bind(onlyQuery, ({ query }) => expectTypeOf(query.q).toBeString());
  });

  it('gives bind handlers the same input', () => {
    bind(full, ({ params, query, body }) => {
      expectTypeOf(params.thingId).toEqualTypeOf<string>();
      expectTypeOf(query.page).toEqualTypeOf<number | undefined>();
      expectTypeOf(body.count).toEqualTypeOf<number>();
    });
  });
});

describe('ResponseBody', () => {
  it('is the union of the declared JSON response bodies (problems excluded)', () => {
    expectTypeOf<ResponseBody<typeof full>>().toEqualTypeOf<
      { id: string } | { created: boolean }
    >();
  });

  it('is unknown when the route declares no JSON response', () => {
    expectTypeOf<ResponseBody<typeof bare>>().toBeUnknown();
    expectTypeOf<ResponseBody<typeof textOnly>>().toBeUnknown();
    bind(textOnly, (_input, res) => expectTypeOf(res).toEqualTypeOf<Response<unknown>>());
  });

  it('types res in the handler', () => {
    expectTypeOf<Parameters<RouteHandler<typeof full>>[1]>().toEqualTypeOf<
      Response<{ id: string } | { created: boolean }>
    >();
    bind(full, (_input, res) => {
      res.json({ id: 'x' });
      res.status(201).json({ created: true });
      // @ts-expect-error -- not a declared response body
      res.json({ nope: 1 });
    });
  });
});
