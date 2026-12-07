import {
  createDocument,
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

/** The Gateway identity headers (ADR 0004), referenced by each operation's `security`. */
export const SECURITY_SCHEMES = {
  userId: {
    type: 'apiKey',
    in: 'header',
    name: 'X-User-Id',
    description: HEADER_DESCRIPTIONS.userId,
  },
  serviceName: {
    type: 'apiKey',
    in: 'header',
    name: 'X-Service-Name',
    description: HEADER_DESCRIPTIONS.serviceName,
  },
} satisfies Record<string, oas31.SecuritySchemeObject>;

type SecurityRequirement = Partial<Record<keyof typeof SECURITY_SCHEMES, string[]>>;

function security(auth: RouteAuth): SecurityRequirement[] {
  if (auth === 'public') return [];
  if (auth === 'user') return [{ userId: [] }];
  if (auth === 'caller') return [{ userId: [] }, { serviceName: [] }];
  return [{ serviceName: [] }];
}

/** Shared `components.parameters.RequestId` (optional request header). */
const requestIdParam = z
  .string()
  .optional()
  .meta({ param: { id: 'RequestId', description: HEADER_DESCRIPTIONS.requestId } });

/** Shared `components.headers.RequestId`: every response carries it. */
const requestIdResponseHeaders = z.object({
  'X-Request-Id': z
    .string()
    .meta({ header: { id: 'RequestId', description: HEADER_DESCRIPTIONS.requestId } }),
});

type ResponseObject = NonNullable<ZodOpenApiResponsesObject['default']>;

function toResponse(spec: ResponseSpec): ResponseObject {
  return {
    description: spec.description,
    headers: requestIdResponseHeaders,
    ...(spec.content
      ? { content: { [spec.content.mediaType]: { schema: spec.content.schema } } }
      : {}),
  };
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

function operationDescription(def: RouteDefinition): string | undefined {
  const { auth } = def;
  if (typeof auth !== 'object') return def.description;
  const allowed = `Callable only by the services: ${auth.services.join(', ')} (\`X-Service-Name\`).`;
  return def.description
    ? `${def.description}

${allowed}`
    : allowed;
}

function toOperation(def: RouteDefinition): ZodOpenApiOperationObject {
  const responses: Record<string, ResponseObject> = {};
  for (const [status, spec] of Object.entries({ ...autoResponses(def), ...def.responses })) {
    responses[status] = toResponse(spec);
  }
  const { body, params, query } = def.request ?? {};
  const description = operationDescription(def);
  return {
    operationId: def.operationId,
    summary: def.summary,
    ...(description ? { description } : {}),
    tags: [...def.tags],
    security: security(def.auth),
    ...(typeof def.auth === 'object' ? { 'x-allowed-services': [...def.auth.services] } : {}),
    requestParams: {
      ...(params ? { path: params } : {}),
      ...(query ? { query } : {}),
      header: z.object({ 'X-Request-Id': requestIdParam }),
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
  const templates = new Map<string, RouteDefinition>();
  const operationIds = new Set<string>();
  for (const def of routes) {
    // `/e/:id` and `/e/:eventId` are one route to Express: compare with the names erased.
    const template = `${def.method} ${def.path.replace(/:\w+/g, ':')}`;
    const clash = templates.get(template);
    if (clash) {
      throw new Error(
        `Duplicate route ${def.method.toUpperCase()} ${def.path} (same as ${clash.path})`,
      );
    }
    templates.set(template, def);
    if (operationIds.has(def.operationId)) {
      throw new Error(`Duplicate operationId ${def.operationId}`);
    }
    operationIds.add(def.operationId);
    const item = (paths[toOpenApiPath(def.path)] ??= {});
    item[def.method] = toOperation(def);
  }
  const doc = createDocument({
    openapi: '3.1.0',
    info: { ...info },
    servers: [{ url: '/', description: 'Behind the Group 4 API Gateway' }],
    components: { securitySchemes: SECURITY_SCHEMES },
    paths,
  });
  // zod-openapi types its result as the union of supported versions; ours is 3.1.
  return doc as oas31.OpenAPIObject;
}
