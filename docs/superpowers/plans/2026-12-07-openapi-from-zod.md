# OpenAPI from Zod (event-service) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every event-service route is declared once with `defineRoute`. That declaration drives auth, Zod validation and the OpenAPI 3.1 document, which `npm run openapi` writes to `openapi/event-service.yaml`.

**Architecture:** Route definitions are pure data (no database, no config), so the generator can import them. `createApp` mounts routes only from bound definitions (`bind(definition, handler)`); the free-form `registerRoutes(app)` hook is removed. At startup it refuses any bound route whose definition is not in the documented list. `buildOpenApiDocument` turns definitions into a `zod-openapi` document. A script writes it as YAML, and CI checks the committed file is current.

**Tech Stack:** Node 24, TypeScript (NodeNext ESM), Express 5, Zod 4.6, `zod-openapi` ^6, `yaml` ^2, Vitest + supertest.

**Spec:** `docs/2026-12-07-openapi-design.md`

## Global Constraints

- Event-service only. Never modify `services/promoter-service/**`. Its `package.json` has an uncommitted change that is not ours: never `git add -A` or `git add .`; add files by path.
- OpenAPI version `3.1.0`. Output file `openapi/event-service.yaml` at the repo root, committed.
- No new env vars. Tuning values are named constants.
- Problem responses use media type `application/problem+json`. The body matches `problem()` in `src/adapters/http/problem.ts`: `type, title, status, detail?, instance, requestId?, errors?[{path, message}]`.
- Headers: `X-User-Id`, `X-Service-Name` (`src/adapters/http/auth.ts`), `X-Request-Id` (`REQUEST_ID_HEADER` in `request-id.ts`).
- Code style per the repo: object-oriented where there is state, no `any`, Prettier-formatted, ESLint clean.

## Review Focus

1. A path with several params (`/events/:eventId/places/:placeId`) must become `/events/{eventId}/places/{placeId}`, not just the first one. Test in Task 1.
2. `queryInteger` (a string → number transform) must be documented as its input, a digit string, not as a number. Otherwise other groups send `?page=2` as JSON numbers they can't send. Test in Task 2.
3. A route with `auth: { services: [...] }` must list the allowed service names in the `X-Service-Name` description, so callers know who is allowed. Test in Task 2.
4. The same Zod schema reused in two routes (for example `eventIdParams`) must not break generation or create duplicate component names. Test in Task 2.
5. On Windows, the generator must write LF line endings, or `openapi:check` fails on Linux CI after a commit from Windows. Test in Task 4.

---

### Task 1: `defineRoute`, `bind`, path conversion and shared OpenAPI components

**Files:**
- Modify: `services/event-service/package.json` (dependency `zod-openapi` ^6.0.3; devDependency `yaml` ^2.9.1), `package-lock.json`
- Create: `services/event-service/src/adapters/http/route.ts`
- Create: `services/event-service/src/adapters/http/openapi-components.ts`
- Test: `services/event-service/test/unit/http/route.test.ts`

**Interfaces:**
- Produces (in `route.ts`):
  - `type RouteAuth = 'public' | 'user' | 'caller' | { services: readonly string[] }`
  - `interface RouteDefinition<B extends ZodType = ZodType, P extends ZodType = ZodType, Q extends ZodType = ZodType>`, with fields `operationId: string; method: 'get' | 'post' | 'put' | 'delete'; path: string` (Express style), `summary: string; description?: string; tags: string[]; auth: RouteAuth; callsOtherServices?: boolean; request?: { body?: B; params?: P; query?: Q }; responses: Record<number, ResponseSpec>`.
  - `type ResponseSpec = { description: string; content?: { mediaType: string; schema: ZodType } }`
  - `defineRoute<B, P, Q>(def: RouteDefinition<B, P, Q>): RouteDefinition<B, P, Q>`, an identity function for inference that throws if `operationId` is empty or a path param in `path` has no `params` schema key.
  - `jsonResponse(schema: ZodType, description: string): ResponseSpec` (media type `application/json`); `problemResponse(description: string): ResponseSpec` (media type `application/problem+json`, schema `problemSchema`).
  - `type RouteInput<R> = { body: z.output<B>; params: z.output<P>; query: z.output<Q> }` (`undefined` for an absent part).
  - `type RouteHandler<R> = (input: RouteInput<R>, res: Response, req: Request) => unknown`
  - `interface BoundRoute { definition: RouteDefinition; handler: RequestHandler[] }` and `bind<R extends RouteDefinition>(definition: R, handler: RouteHandler<R>): BoundRoute`. The `handler` array is the auth guard (none for `public`, `requireUser`, `requireCaller`, or `requireService(...services)`), then `validate(request)`, then a wrapper calling `handler(input(res), res, req)`.
  - `toOpenApiPath(path: string): string` (`:id` → `{id}`, every occurrence).
- Produces (in `openapi-components.ts`): `problemSchema` (Zod object with `.meta({ id: 'Problem' })`), `fieldErrorSchema` (`.meta({ id: 'FieldError' })`), `HEADER_DESCRIPTIONS: Record<'userId' | 'serviceName' | 'requestId', string>`.

- [ ] **Step 1: Install the dependencies without picking up the promoter-service change**

```bash
git stash push -- services/promoter-service/package.json
npm install -w @group2/event-service zod-openapi@^6.0.3
npm install -w @group2/event-service -D yaml@^2.9.1
git stash pop
```
Expected: `git diff --stat package-lock.json` shows only zod-openapi/yaml entries, and `git status` shows `services/promoter-service/package.json` modified again.

- [ ] **Step 2: Write the failing tests in `test/unit/http/route.test.ts`**

- `toOpenApiPath`: `'/events/:eventId'` → `'/events/{eventId}'`; `'/events/:eventId/places/:placeId'` → `'/events/{eventId}/places/{placeId}'`; `'/health/live'` unchanged.
- `defineRoute` throws when `path` is `/events/:eventId` and `request.params` is missing, and when `operationId` is `''`.
- `bind` + supertest (mount `...bound.handler` on a bare `express()` with `express.json()`, `identify`, and the `errorHandler` from `problem.ts`):
  - `auth: 'user'` without `X-User-Id` → 401.
  - `auth: { services: ['tickets'] }` with `X-Service-Name: reviews` → 403.
  - With a body schema `z.object({ reason: z.string().min(1) })` and body `{}` → 400 with `errors[0].path === 'body.reason'`.
  - Valid request → the handler receives the parsed input (`params.eventId === 'e1'`, `query.page === 2` from `queryInteger`) and its response is returned.
  - `auth: 'public'` with no headers → reaches the handler.

- [ ] **Step 3: Run them and see them fail**

Run: `npm test -w @group2/event-service -- test/unit/http/route.test.ts`
Expected: FAIL, cannot resolve `../../../src/adapters/http/route.js`.

- [ ] **Step 4: Implement `route.ts` and `openapi-components.ts` with the interfaces above**

`problemSchema` must mirror `problem()` exactly: `type: string, title: string, status: int, detail?: string, instance: string, requestId?: string, errors?: FieldError[]`. Reuse the existing `validate`, `input` and auth guards; don't reimplement them.

- [ ] **Step 5: Run the tests, then typecheck and lint**

Run: `npm test -w @group2/event-service -- test/unit/http/route.test.ts && npm run typecheck -w @group2/event-service && npm run lint -w @group2/event-service`
Expected: PASS, no type errors, no lint errors.

- [ ] **Step 6: Commit**

```bash
git add services/event-service/package.json package-lock.json services/event-service/src/adapters/http/route.ts services/event-service/src/adapters/http/openapi-components.ts services/event-service/test/unit/http/route.test.ts
git commit -m "feat(event): defineRoute declares auth, validation and docs of a route in one place"
```

### Task 2: `buildOpenApiDocument`

**Files:**
- Create: `services/event-service/src/adapters/http/openapi-document.ts`
- Test: `services/event-service/test/unit/http/openapi-document.test.ts`

**Interfaces:**
- Consumes: `RouteDefinition`, `toOpenApiPath`, `problemResponse` (Task 1), `problemSchema`, `HEADER_DESCRIPTIONS` (Task 1).
- Produces: `interface ApiInfo { title: string; version: string; description?: string }` and `buildOpenApiDocument(routes: readonly RouteDefinition[], info: ApiInfo): oas31.OpenAPIObject` (type from `zod-openapi`).

Rules, all to be tested:
- One operation per definition at `paths[toOpenApiPath(path)][method]`, with `operationId`, `summary`, `description`, `tags`. `requestParams.path` = `params`, `requestParams.query` = `query`, JSON `requestBody` = `body` (required).
- Header params from `auth`: `'user'` → `X-User-Id` required. `'caller'` → `X-User-Id` and `X-Service-Name` both optional, with a description saying one is required. `{ services }` → `X-Service-Name` required, description lists the services. `'public'` → none. Every operation also gets an optional `X-Request-Id` header.
- Responses added automatically, and never overwriting one the definition declares: `400` when `request` has any part, `401` for any auth except public, `403` for `{ services }`, `503` when `callsOtherServices`, `500` always. All are `problemResponse`.
- Two definitions with the same method + path → throw `Duplicate route GET /x`.

- [ ] **Step 1: Write the failing tests**

Build documents from small inline definitions and assert:
- `doc.openapi === '3.1.0'` and `doc.info` matches the input.
- `/events/{eventId}` → `get` has `operationId`, a path parameter `eventId` that is `required: true`, and a `200` JSON response.
- `auth: 'user'` → the parameters include `{ in: 'header', name: 'X-User-Id', required: true }`. `{ services: ['tickets','reviews'] }` → `X-Service-Name` is required and its description contains `tickets` and `reviews`. `'public'` → no `X-User-Id`/`X-Service-Name`, but `X-Request-Id` is present.
- Auto responses: a route with a body and `auth: 'user'` has `400`, `401` and `500`, and no `403`. Its `400` content is under `application/problem+json` and refers to `#/components/schemas/Problem`.
- A definition that declares its own `400` keeps its own description.
- `query: z.object({ page: queryInteger })` → the `page` query parameter schema is `type: 'string'` with a `pattern`.
- The same `eventIdParams` object in two routes builds fine, and `components.schemas` has exactly one `Problem`.
- Duplicate method + path → throws `Duplicate route`.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test -w @group2/event-service -- test/unit/http/openapi-document.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `buildOpenApiDocument` with `createDocument` from `zod-openapi`**

Header parameters go in `requestParams.header` as a `z.object`, with `.meta({ description })` on each header.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm test -w @group2/event-service -- test/unit/http && npm run typecheck -w @group2/event-service`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/http/openapi-document.ts services/event-service/test/unit/http/openapi-document.test.ts
git commit -m "feat(event): build the OpenAPI 3.1 document from route definitions"
```

### Task 3: `createApp` mounts only bound routes; platform routes and `GET /openapi.json`

**Files:**
- Create: `services/event-service/src/adapters/http/routes/platform.routes.ts` (definitions `liveRoute`, `readyRoute`, `metricsRoute`, `openApiRoute`, and `platformRoutes` (all four))
- Create: `services/event-service/src/adapters/http/routes/index.ts` (`export const apiRoutes: RouteDefinition[] = []`, plus a comment: feature authors add their `<feature>.routes.ts` definitions here) and `export const EVENT_SERVICE_API_INFO: ApiInfo` (title `Event Management Service API`, version `0.1.0`, a one-line description, Group 2)
- Modify: `services/event-service/src/adapters/http/app.ts`
- Modify: `services/event-service/src/main/api.ts`
- Modify: `services/event-service/test/integration/example-endpoint.test.ts`, `services/event-service/test/integration/health.test.ts`
- Modify: `services/event-service/README.md` (section "How to add an endpoint")

**Interfaces:**
- Consumes: `defineRoute`, `bind`, `BoundRoute`, `jsonResponse` (Task 1); `buildOpenApiDocument`, `ApiInfo` (Task 2).
- Produces: in `AppDeps`, `registerRoutes` is removed and replaced by `routes?: BoundRoute[]` and `documentedRoutes?: readonly RouteDefinition[]` (default `apiRoutes`). `createApp` mounts the platform routes and every `routes` entry with `app[definition.method](definition.path, ...handler)`, in the same place `registerRoutes` was. It throws `Route GET /x is not in the documented routes (src/adapters/http/routes/index.ts)` at construction when a bound definition is not in `documentedRoutes` (reference equality). `GET /openapi.json` returns `buildOpenApiDocument([...platformRoutes, ...documentedRoutes], EVENT_SERVICE_API_INFO)`, built once at startup, with `auth: 'public'`.

- [ ] **Step 1: Write the failing tests**

In `health.test.ts`, add:
- `GET /openapi.json` → 200, `body.openapi === '3.1.0'`, and `body.paths` has `/health/live`, `/health/ready`, `/metrics` and `/openapi.json`.
- `createApp({ logger, routes: [bind(someDef, h)] })` where `someDef` is not in `documentedRoutes` → throws `/not in the documented routes/`.
- `createApp({ logger, routes: [bind(def, h)], documentedRoutes: [def] })` → the route answers, and `/openapi.json` contains it.
- Existing health and metrics responses are unchanged (the existing tests still pass).

Rewrite `example-endpoint.test.ts` to declare its two routes with `defineRoute` and wire them with `routes` + `documentedRoutes`. Its assertions stay as they are.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test -w @group2/event-service -- test/integration/health.test.ts`
Expected: FAIL, `/openapi.json` gives 404.

- [ ] **Step 3: Implement**

The platform definitions describe the real bodies: live `{ status: 'ok' }`; ready `{ status: 'ok' | 'unavailable', checks: [{ name, status: 'ok' | 'failed', error? }] }` with 200 and 503; metrics `text/plain` (Prometheus exposition, schema `z.string()`); openapi `application/json`. The existing handlers stay; only their mounting moves to `bind`. Keep the RouteTemplate tracking working, since the metrics tests cover it. In `api.ts`, replace `registerRoutes` with `routes: []` and move the wiring comment over, showing `bind(createEventRoute, ...)`.

- [ ] **Step 4: Update the README "How to add an endpoint" section**

Step 2 becomes "Route definition in `src/adapters/http/routes/<feature>.routes.ts` with `defineRoute` (schemas, auth, responses: use `jsonResponse` / `problemResponse` for 404/409/422), added to `apiRoutes`". Step 3 becomes "`bind(definition, (input, res) => ...)` in `main/api.ts` `routes`". Add a step: "run `npm run openapi` and commit `openapi/event-service.yaml`". Remove the now-redundant guard and validate instructions.

- [ ] **Step 5: Run the whole event-service suite, typecheck and lint**

Run: `npm test -w @group2/event-service && npm run typecheck -w @group2/event-service && npm run lint -w @group2/event-service`
Expected: PASS. Database tests need Docker; without it, use `SKIP_DB_TESTS=1` and say so in the report.

- [ ] **Step 6: Commit**

```bash
git add services/event-service/src/adapters/http services/event-service/src/main/api.ts services/event-service/test/integration/example-endpoint.test.ts services/event-service/test/integration/health.test.ts services/event-service/README.md
git commit -m "feat(event): routes are mounted only from documented definitions; serve /openapi.json"
```

### Task 4: Generator, committed YAML and CI check

**Files:**
- Create: `services/event-service/src/main/openapi.ts`
- Create: `openapi/event-service.yaml` (generated)
- Modify: `services/event-service/package.json` (scripts), root `package.json` (scripts), `.github/workflows/ci.yml`, `.prettierignore`
- Modify: `docs/2026-12-07-openapi-design.md` (Status: implemented), `docs/README.md` (link to the design)
- Test: `services/event-service/test/unit/openapi-generator.test.ts`

**Interfaces:**
- Consumes: `buildOpenApiDocument`, `platformRoutes`, `apiRoutes`, `EVENT_SERVICE_API_INFO`.
- Produces: `class OpenApiGenerator` with `static render(): string` (YAML text: `yaml` `stringify` with `lineWidth: 0`, `\n` line endings, ending in one newline) and `static readonly OUTPUT` (absolute path to `<repo>/openapi/event-service.yaml`, resolved from `import.meta.url`). The module's top level runs only when it is the entry point (`import.meta.url === pathToFileURL(process.argv[1]).href`). With no args it writes `OUTPUT`. With `--check` it exits 1 and prints `openapi/event-service.yaml is out of date: run npm run openapi` when the file differs from `render()`.

- [ ] **Step 1: Write the failing test**

- `OpenApiGenerator.render()` starts with `openapi: 3.1.0`, contains `/health/live:`, has no `\r`, and ends with exactly one `\n`.
- Calling it twice gives identical strings (deterministic).

- [ ] **Step 2: Run it and see it fail**

Run: `npm test -w @group2/event-service -- test/unit/openapi-generator.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/main/openapi.ts` and the scripts**

event-service scripts: `"openapi": "tsx src/main/openapi.ts"`, `"openapi:check": "tsx src/main/openapi.ts --check"`. Root scripts: `"openapi": "npm run openapi --workspaces --if-present"` and the same for `openapi:check`. Add `openapi/` to `.prettierignore`. In `ci.yml`, after `npm run build`, add `- run: npm run openapi:check`.

- [ ] **Step 4: Generate and verify**

Run: `npm run openapi && npm run openapi:check && npx @redocly/cli@latest lint openapi/event-service.yaml`
Expected: the file is written, the check exits 0, and the Redocly lint reports no errors (warnings such as a missing license or servers are acceptable). If Redocly cannot be downloaded, say so and skip it.

- [ ] **Step 5: Prove the check catches drift**

Change any `summary` in `platform.routes.ts`, run `npm run openapi:check`, expect exit 1 with the message, then revert the change.

- [ ] **Step 6: Full verification**

Run: `npm run format:check && npm run lint && npm run typecheck && npm test -w @group2/event-service`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add services/event-service/src/main/openapi.ts services/event-service/test/unit/openapi-generator.test.ts services/event-service/package.json package.json package-lock.json .github/workflows/ci.yml .prettierignore openapi/event-service.yaml docs/2026-12-07-openapi-design.md docs/README.md
git commit -m "feat(event): npm run openapi writes openapi/event-service.yaml; CI checks it is current"
```
