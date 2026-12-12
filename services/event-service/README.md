# @group2/event-service

Owns the Event entity (spec 2.2 and 2.3): creating, publishing, postponing, cancelling and completing events,
booking places, and querying events. The infrastructure is in place (database, outbox, caller rules, validation,
error mapping); the operations are being added one issue at a time.

## Processes

One image, two processes:

- API: `node dist/main/api.js` (default CMD), port `PORT` (default 3002).
- Worker: `node dist/main/worker.js` (compose overrides the command). Runs the outbox relay, the "Event Ends"
  scheduled job and the BookingCancelled consumer. Run exactly one replica.

## Run

From the repo root (after `npm install`):

```
npm run build -w @group2/contracts   # contracts compiles to dist; build it first
npm run dev -w @group2/event-service
npm run dev:worker -w @group2/event-service
```

`dev` and `dev:worker` run through `tsx` and do not load the tracing bootstrap, so they export no traces even
with `OTEL_EXPORTER_OTLP_ENDPOINT` set. Tracing needs the `--import` preload, as in `npm start` and
`npm run start:worker` (after `npm run build`: `node --import ./dist/main/telemetry.js dist/main/api.js`).

```
npm test -w @group2/event-service     # needs Docker: starts a PostgreSQL with Testcontainers
SKIP_DB_TESTS=1 npm test -w @group2/event-service   # no database tests, no Docker
```

Database: `npm run db:migrate -w @group2/event-service -- --name <change>` creates a migration after you edit
`prisma/schema.prisma` (needs `DATABASE_URL`); `db:deploy` applies them (Compose runs it in `event-migrate`).
The Prisma client is generated into `src/generated/` (git-ignored) by `build`, `test` and `typecheck`.

Docker (repo root as context): `docker build -f services/event-service/Dockerfile .`

## Smoke walkthrough (requestPlaces and bookPlace)

`scripts/smoke-booking.sh` drives the two endpoints by hand against a locally running API, the mocks and
Postgres: list places, book, rebook, 403, Places `fail` (503, then the circuit breaker opening), recovery, and
Places `slow` (503 after the 3 s client timeout). `createEvent` does not exist yet, so the script first inserts a
DRAFT with `scripts/seed-draft.ts` (random future days, owner a fixed promoter UUID) and asks the mocks for tokens
(`POST /users/token`): no token (401), a `client` token (403 `forbidden-role`), then the owner's `promoter` token.
Needs `curl`; uses `jq` if present.

From the repo root, in separate terminals (the broker is not needed by the API, only its env var):

```
# 1. Postgres. Compose does not publish event-db's port, so run one on the host (5440 here):
docker run -d --name event-db-local -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=event -p 5440:5432 postgres:17-alpine
export DATABASE_URL=postgresql://postgres:postgres@localhost:5440/event
npm run db:deploy -w @group2/event-service

# 2. The mocks on the host (port 4000); MOCK_JWT_ISSUER is the `iss` of the tokens they sign
MOCK_JWT_ISSUER=http://localhost:4000/users npm run dev -w @group2/mocks

# 3. The API (port 3002, internal listener 3003); BROKER_URL and PROMOTER_SERVICE_URL only have to be valid URLs.
#    JWT_ISSUER is the mocks' stand-in for Users, so the tokens they sign verify here.
JWT_ISSUER=http://localhost:4000/users BROKER_URL=amqp://guest:guest@localhost:5672 PROMOTER_SERVICE_URL=http://localhost:3001 \
PLACES_API_URL=http://localhost:4000/places TICKETS_API_URL=http://localhost:4000/tickets \
REVIEWS_API_URL=http://localhost:4000/reviews npm run dev -w @group2/event-service

# 4. The walkthrough (DATABASE_URL as above; API and MOCKS override the base URLs)
bash services/event-service/scripts/smoke-booking.sh
```

The script resets the Places fault to `ok` when it ends. Stop the container with `docker rm -f event-db-local`.

## Environment

| Var                                                                    | Default     | Notes                              |
| ---------------------------------------------------------------------- | ----------- | ---------------------------------- |
| NODE_ENV                                                               | development | development, test, production      |
| PORT                                                                   | 3002        | public listener                    |
| INTERNAL_PORT                                                          | 3003        | internal listener (not published)  |
| JWT_ISSUER                                                             | none        | required, issuer URL of the tokens |
| LOG_LEVEL                                                              | info        | pino level                         |
| DATABASE_URL                                                           | none        | required                           |
| BROKER_URL                                                             | none        | required (AMQP URL of RabbitMQ)    |
| PROMOTER_SERVICE_URL, PLACES_API_URL, TICKETS_API_URL, REVIEWS_API_URL | none        | required (Compose points at mocks) |

## Authentication and roles

Identity comes from the JWT of Group 4's Users service, sent as `Authorization: Bearer <token>` and verified
in the service ([ADR 0010](../../docs/adr/0010-verify-jwt-in-service-internal-listener.md), which supersedes
ADR 0004): RS256 signature against the keys at `${JWT_ISSUER}/.well-known/jwks.json` (cached), `iss` equal to
`JWT_ISSUER`, `aud` `dcn-event-platform`, `exp`, and a `sub` (the user id). The `roles` claim is a
comma-separated string (`client`, `promoter`, `venue-manager`, `admin`). The service is reachable from the internet,
so `X-User-Id` and `X-User-Roles` are never trusted (a mismatch with the token is logged and ignored).

| Route auth            | Meaning                                                                               | Refusal                                  |
| --------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------- |
| `public`              | anyone; a bad token is still a 401                                                    | 401 `invalid-token`                      |
| `user`                | any valid token                                                                       | 401 `unauthenticated`                    |
| `{ roles: [...] }`    | a valid token holding one of the roles (`requestPlaces`, `bookPlace` need `promoter`) | 401, or 403 `forbidden-role` naming them |
| `caller`              | a valid token, or `X-Service-Name` on the internal listener                           | 401                                      |
| `{ services: [...] }` | only those services, internal listener only                                           | 401 (no name), 403 `forbidden-service`   |

The API runs two listeners: the public one (`PORT`) takes bearer tokens only and ignores `X-Service-Name`; the
internal one (`INTERNAL_PORT`) serves every route, also accepts `X-Service-Name`, and is the only one that mounts
`{ services }` routes (404 on the public one). Publish only the public port; keep 3003 on the private network.
Locally, get a token from the mocks: `curl -X POST localhost:4000/users/token -H 'content-type: application/json'
-d '{"roles":["promoter"]}'`. In tests use `test/support/auth.ts` (`asUser(userId, roles)`).

## The worker

`src/main/worker.ts` is its composition root. It starts, in this order: the BookingCancelled consumer
(`register()`), the broker connection (`connection.start()`, which connects in the background), then two
`IntervalJob`s.

| Job          | Every | What it does                                                                                       |
| ------------ | ----- | -------------------------------------------------------------------------------------------------- |
| outbox-relay | 1 s   | `OutboxRelay.relayOnce()`: publishes pending outbox rows to the `events` exchange, marks them sent |
| event-ends   | 60 s  | `CompleteEndedEvents.run(now)`: completes published events whose end date has passed               |

The consumer reads `BookingCancelled` from the `places` exchange and cancels the event. It is idempotent
(`processed_message`), dead-letters invalid messages and retries a failing handler once; see
[ADR 0008](../../docs/adr/0008-idempotent-consumer-and-dead-letter-queue.md). Exchanges (owned by Group 4's broker and only checked), queues, intervals and
backoff are constants in `adapters/messaging/`, not env vars.

If the broker is down the worker keeps running: the relay leaves rows unpublished and records the attempts, the
connection retries with backoff, and everything resumes by itself on reconnect. The worker also serves
`/health/live` and `/health/ready` on `PORT` (ready needs the database and the broker). Dead-lettered messages sit in
the dead-letter queue (see `adapters/messaging/topology.ts`) until someone inspects them, for example in the
RabbitMQ management UI at http://localhost:15672 (dcn_admin / local-dev-password).

## Layout

```
src/
  config.ts            env validation
  main/                composition roots: api.ts, worker.ts
  domain/              aggregate, state machine, rules
  application/         commands/, queries/, ports
  adapters/            http/, db/, clients/, messaging/
  shared/logger.ts
prisma/                schema + migrations
test/                  unit/, integration/
```

Each folder has a README with its intent (recommended, not enforced). Design:
[docs/2026-11-28-codebase-organization-design.md](../../docs/2026-11-28-codebase-organization-design.md).

## How to add an endpoint

The worked example is `test/integration/example-endpoint.test.ts`: copy its shape.

1. **Use case** in `src/application/commands/<op>.ts` or `queries/<op>.ts`: a class that takes ports
   (`src/application/ports.ts`) in its constructor and has one `execute(...)` method.
   - Query: read through `EventRepository`.
   - Command: everything inside `unitOfWork.run(async (tx) => { ... })`: load the event, check ownership
     (`event.assertOwnedBy(userId)`), call **one** aggregate method, `tx.events.update(event)` (or `add`), then
     `tx.outbox.add(integrationEvents.toOutboxMessages(event.pullDomainEvents()))`. The event and its messages
     commit together, or neither does.
2. **Route definition** in `src/adapters/http/routes/<feature>.routes.ts` with `defineRoute` (schemas, auth,
   responses: use `jsonResponse` / `problemResponse` for 404/409/422), added to `apiRoutes` in
   `routes/index.ts`. Query values arrive as strings: use `queryInteger` (from `validate.ts`) for numbers, never
   `z.coerce.number()` / `z.coerce.boolean()`. `params` and `query` are `z.object(...)`, and the `params` keys
   must equal the path's `:names`.
   - Give a schema used by more than one route (a response object, shared params) a `.meta({ id: 'Event' })`:
     it becomes one `components.schemas` entry. A schema without an id is inlined at every use.
   - An id'd schema whose input and output differ (a `.default()` or a transform) and that is used both as a
     request and a response yields two components, `Event` and `EventOutput`.
   - Two different schemas with the same id make `npm run openapi` throw; so do a duplicate `operationId` and
     two paths that differ only in param names (`/events/:id` and `/events/:eventId`).
3. **Wire it** with `bind(definition, (input, res) => ...)` in `src/main/api.ts` `routes`. The caller rule and
   validation come from the definition; read the caller with `identity(res)`. `input.body`/`params`/`query` are
   typed from the schemas, and `res.json(...)` accepts only a declared JSON response body. A definition listed
   in `apiRoutes` but not bound is logged as a warning at startup (it would be published yet answer 404).
4. **Regenerate the contract**: run `npm run openapi` and commit `openapi/event-service.yaml`.
5. **Tests**: a unit test of the use case with in-memory fakes of the ports, and one supertest integration test.

Errors need no handling in the route: throw domain errors (400/403/404/409 by their `kind`, problem `type`
`urn:group2:problem:<code>`); a concurrent edit becomes 409 `concurrency-conflict`; validation failures are 400
with an `errors` list. Every write to an event goes through `update`, which fails if someone else saved it first.

## Calling another service

Outbound calls go through `src/adapters/clients/`: one `ResilientHttpClient` per dependency (Promoter Service,
Places, Tickets, Reviews) wrapped by a client class that is the anti-corruption layer (the other group's JSON
stays in that one file). `src/main/api.ts` builds them; use cases receive the port (`PlacesClient`, ...), never
`fetch`.

- Each call has a timeout (`TIMEOUT_MS` on the client class) inside a circuit breaker (`DEFAULT_BREAKER`).
- Timeout, network error, 5xx, a malformed body or an open breaker throw `DependencyUnavailableError`: 503
  `dependency-unavailable`. Places 409/422 become `PlacesRefusedError` with the same status. Other 4xx never
  open the breaker. See [ADR 0007](../../docs/adr/0007-timeout-and-circuit-breaker-on-outbound-calls.md).
- Booking a place (Booking and Rebooking) goes through `BookingFlow.bookAndSave`, which books with Places,
  saves, and compensates or retries the save as needed.
- Dependencies are not in `/health/ready`: a downstream that is down must not take the API out of rotation.

Local runs use the fakes in `mocks/` (`docker compose up` starts them; `mocks/README.md` has the seeded venues and
how to make a dependency fail to watch the breaker open). Tests: `test/integration/clients-against-mocks.test.ts`.

## Fallback on owner reads

`src/application/place-copy-refresh.ts` (`PlaceCopyRefresh`) refreshes an event's stored place name and city from
Places on owner reads. If Places is unavailable or its breaker is open, the stored copy is returned (no 503), with
one warn log and one `fallbacks_total` count. A version conflict while saving the refreshed copy also returns the
loaded event. It is built in `src/main/api.ts`; the owner read endpoints that call it are still to be added.
Tests: `test/unit/application/place-copy-refresh.test.ts`, `test/integration/place-copy-fallback.test.ts`.

## Observability

- Health: `GET /health/live` and `/health/ready` (API and worker).
- Metrics: `GET /metrics` (API and worker, `prom-client`, `src/adapters/observability/metrics.ts`): HTTP requests and
  duration by route template, breaker state, dependency calls, fallbacks, outbox backlog and publishes, consumed
  messages by outcome.
- Traces: OpenTelemetry, bootstrapped by `src/main/telemetry.ts` (`npm start` loads it with `node --import`). Off
  unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; `OTEL_SERVICE_NAME` is optional (default `event-service`). The trace
  context travels through the outbox row and the AMQP `traceparent` header (`MessageTracing`). Rows written with no
  active span (for example by the Event Ends job) are published with no span.
- Logs: pino JSON with `trace_id` and `span_id`.

Prometheus, Tempo, Loki, Alloy and Grafana run from the root `docker-compose.yml`; how to start them, what is
collected and the demo script are in [observability/README.md](../../observability/README.md). Decision:
[ADR 0009](../../docs/adr/0009-observability-stack.md).
