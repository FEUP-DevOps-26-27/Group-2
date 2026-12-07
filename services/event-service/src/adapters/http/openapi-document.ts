import {
  createDocument,
  type ZodObjectInput,
  type ZodOpenApiOperationObject,
  type ZodOpenApiPathsObject,
  type ZodOpenApiResponsesObject,
  type oas31,
} from 'zod-openapi';
import { z } from 'zod';
import { HEADER_DESCRIPTIONS } from './openapi-components.js';
import {
  problemResponse,
  toOpenApiPath,
  type ResponseSpec,
  type RouteAuth,
  type RouteDefinition,
} from './route.js';

export interface ApiInfo {
  title: string;
  version: string;
  description?: string;
}

const requestIdHeader = z.string().optional().meta({ description: HEADER_DESCRIPTIONS.requestId });

function headerShape(auth: RouteAuth): Record<string, z.ZodType> {
  const shape: Record<string, z.ZodType> = {};
  if (auth === 'user') {
    shape['X-User-Id'] = z.string().meta({ description: HEADER_DESCRIPTIONS.userId });
  } else if (auth === 'caller') {
    shape['X-User-Id'] = z
      .string()
      .optional()
      .meta({
        description: `${HEADER_DESCRIPTIONS.userId} One of X-User-Id or X-Service-Name is required.`,
      });
    shape['X-Service-Name'] = z
      .string()
      .optional()
      .meta({
        description: `${HEADER_DESCRIPTIONS.serviceName} One of X-User-Id or X-Service-Name is required.`,
      });
  } else if (auth !== 'public') {
    shape['X-Service-Name'] = z.string().meta({
      description: `${HEADER_DESCRIPTIONS.serviceName} Allowed services: ${auth.services.join(', ')}.`,
    });
  }
  shape['X-Request-Id'] = requestIdHeader;
  return shape;
}

type ResponseObject = NonNullable<ZodOpenApiResponsesObject['default']>;

function toResponse(spec: ResponseSpec): ResponseObject {
  return spec.content
    ? {
        description: spec.description,
        content: { [spec.content.mediaType]: { schema: spec.content.schema } },
      }
    : { description: spec.description };
}

function autoResponses(def: RouteDefinition): Record<number, ResponseSpec> {
  const auto: Record<number, ResponseSpec> = {};
  const { request, auth } = def;
  if (request && (request.body || request.params || request.query)) {
    auto[400] = problemResponse('The request is invalid.');
  }
  if (auth !== 'public') auto[401] = problemResponse('The caller is not authenticated.');
  if (typeof auth === 'object') auto[403] = problemResponse('The calling service is not allowed.');
  if (def.callsOtherServices) auto[503] = problemResponse('A dependency is unavailable.');
  auto[500] = problemResponse('Unexpected error.');
  return auto;
}

function toOperation(def: RouteDefinition): ZodOpenApiOperationObject {
  const responses: Record<string, ResponseObject> = {};
  for (const [status, spec] of Object.entries({ ...autoResponses(def), ...def.responses })) {
    responses[status] = toResponse(spec);
  }
  const { body, params, query } = def.request ?? {};
  return {
    operationId: def.operationId,
    summary: def.summary,
    ...(def.description ? { description: def.description } : {}),
    tags: def.tags,
    requestParams: {
      ...(params ? { path: params as ZodObjectInput } : {}),
      ...(query ? { query: query as ZodObjectInput } : {}),
      header: z.object(headerShape(def.auth)),
    },
    ...(body
      ? { requestBody: { required: true, content: { 'application/json': { schema: body } } } }
      : {}),
    responses: responses as ZodOpenApiResponsesObject,
  };
}

export function buildOpenApiDocument(
  routes: readonly RouteDefinition[],
  info: ApiInfo,
): oas31.OpenAPIObject {
  const paths: ZodOpenApiPathsObject = {};
  for (const def of routes) {
    const key = toOpenApiPath(def.path);
    const item = (paths[key] ??= {});
    if (item[def.method]) {
      throw new Error(`Duplicate route ${def.method.toUpperCase()} ${def.path}`);
    }
    item[def.method] = toOperation(def);
  }
  const doc = createDocument({ openapi: '3.1.0', info: { ...info }, paths });
  // zod-openapi types its result as the union of supported versions; ours is 3.1.
  return doc as oas31.OpenAPIObject;
}
