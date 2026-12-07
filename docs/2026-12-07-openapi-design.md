# OpenAPI from Zod (event-service)

Date: 2026-12-07. Status: implemented.

## Why

The final delivery (2026-12-21) needs the API specified in OpenAPI, uploaded as a zip of files. The organization design (2026-11-28) already decided the document is **generated from the Zod schemas**, so it cannot drift from the validation and other groups get a machine-readable contract. No endpoint exists yet (#6–#16 are open), so this work prepares the tooling; each endpoint author documents their own route by writing it.

## Goals

- One route declaration (`defineRoute`) that both drives the Express validation and auth and goes into the OpenAPI document. A route cannot be served without being documented.
- `npm run openapi` writes `openapi/event-service.yaml` (OpenAPI 3.1). The YAML is committed; it is the file handed in.
- CI fails when the committed YAML is out of date.
- The existing endpoints (`/health/live`, `/health/ready`, `/metrics`) are documented through the same mechanism, as the worked example.
- Shared components: the RFC 9457 problem body (with `errors[]` and `requestId`), the `X-User-Id` / `X-Service-Name` headers, `X-Request-Id`.

## Non-goals

- The promoter-service (Daniel's). The mechanism lives in the event-service; Daniel can copy it.
- Writing any of the #6–#16 endpoints.
- Runtime validation of response bodies (response schemas type the handler and document the API; tests can check them).
- Documenting the RabbitMQ messages (AsyncAPI). Out of scope.

## Approaches

- **A. `defineRoute` (chosen by the user).** One object per route: method, path, auth rule, request schemas (params, query, body, headers), responses. Mounting it applies auth and `validate`; the generator reads the same objects.
- B. Keep `validate()` as is and register each route for the docs separately. Rejected: the second step gets forgotten and the YAML silently misses routes.
- Library: **`zod-openapi`** (v6, Zod 4 peer, builds on Zod's own JSON Schema). Picked in the infrastructure design; `@asteasolutions/zod-to-openapi` is the fallback if it does not fit. `yaml` writes the file.

## Design

- `adapters/http/route.ts`: `defineRoute({ operationId, method, path, summary, tags, auth, request, responses })`, where `auth` is `'public' | 'user' | 'caller' | { services: [...] }`, mapped to the existing `requireUser` / `requireCaller` / `requireService`. `mountRoute(router, route, handler)` applies the auth guard, then `validate`, then the handler. The handler's input is typed from the schemas. Paths are written Express-style (`/events/:eventId`) and converted to `{eventId}` for the document.
- Route definitions are pure data in `adapters/http/routes/<feature>.routes.ts`, importable without a database or config, and collected in one list (`apiRoutes`) that the composition root mounts and the generator reads.
- Responses that every route shares are added by `defineRoute`: 400 when it has request schemas, 401/403 from `auth`, 500. 503 (dependency down) is added on the routes that call another group's service, via a flag.
- `scripts/openapi.ts` (run with `tsx`): builds the document with `createDocument` and writes `openapi/event-service.yaml`. `npm run openapi:check` regenerates and fails when the committed file changed; CI runs it.
- `createApp` mounts feature routes only from `bind(definition, handler)` (the free-form `registerRoutes(app)` hook goes), and refuses to start when a bound definition is not in the documented list: the guarantee behind "cannot be served undocumented". (Planned first as a test walking the Express router; a startup check is stronger and needs no database.)
- `CONTRIBUTING.md` (or the http adapter README) gets a short "adding an endpoint" section with an example.

## Constraints

- Zod 4 (`4.6.x`), Express 5, Node 24, ESM. No new env vars.
- Query helpers with transforms (`queryInteger`) must document their **input** (a digit string), which `zod-openapi` does for request schemas.
- Does not touch the promoter-service or its uncommitted `package.json` change.

## Left to the builder

- The exact `info` block (title, version from `package.json`, servers).
- Whether to also serve the document at `GET /openapi.json` (cheap; my call: yes, behind no auth).
- File names inside `adapters/http/routes/`.
