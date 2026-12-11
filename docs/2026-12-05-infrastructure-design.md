# Infrastructure for the Promoter and Event services: design

Date: 2026-12-05. Status: proposed. Builds on [the codebase organisation design](2026-11-28-codebase-organization-design.md) (called "the 11-28 design" below). Section numbers like "§7" refer to that document.

## 1. Intent

The domain model (aggregates, value objects, domain events) is merged. Every spec operation is an open GitHub issue (#2–#16), and four team members are about to implement them in parallel. One member owns the **infrastructure** around the domain: everything an endpoint needs that is not its own business logic.

This work has two goals:

1. **Do not block the endpoint authors.** After the first PR, a person implementing an issue writes only `application/commands|queries/<op>.ts`, a route and tests. Persistence, authentication, validation plumbing and error mapping are already there.
2. **Implement the patterns the final report needs** (deadline 2026-12-21): at least 2 resilience and 2 observability patterns, specified **and** implemented, plus the security implementation and the OpenAPI specification. Issues #17–#20 hold the patterns.

A third, smaller goal: record the architecture decisions as ADRs in `docs/adr/`, so the report's "architectural decisions justified" section can be written from them.

## 2. Goals, non-goals, anti-goals

**Goals**

- Prisma schema, migrations and repositories for both services, with optimistic concurrency (`version`) and a shared transaction for the event row and its outbox rows.
- The inbound HTTP plumbing: authentication headers, request validation, error mapping, and wiring of routers in `main/`.
- Outbound HTTP clients for the Promoter service and Groups 1, 3 and 5, with timeouts and circuit breakers, and local mocks of Groups 1, 3 and 5.
- RabbitMQ messaging: message schemas, outbox relay, the Event Ends job, and the idempotent `BookingCancelled` consumer.
- Observability: health checks (already there), structured logs with request-id correlation (already there), and Prometheus metrics.
- OpenAPI documents generated from the Zod request and response schemas.
- `docs/adr/` with the decisions taken so far and the ones this work takes.

**Non-goals**

- The endpoints themselves (#2–#16). Their commands, queries, routes and tests belong to the other members. This work gives them one worked **example route** per service so they have a pattern to copy. The example is the health route or a trivial read, not a real issue.
- Deployment beyond Docker Compose (open question Q8 of the 11-28 design).
- Distributed tracing with an OpenTelemetry collector. It is a possible third observability pattern if time allows (see §8), not a goal.
- Authentication itself. The Gateway (Group 4) authenticates. We trust `X-User-Id` and `X-Service-Name` (§7).

**Anti-goals (a failure even if it works)**

- Endpoint authors waiting on infrastructure, or editing the same infrastructure files at the same time. Phase 1 must be done first and fast.
- Business rules in adapters, or Prisma/amqplib/`fetch` imported in `domain/` or `application/` (§3 boundaries).
- A pattern in the report with no code behind it, or code with no test that shows the pattern working (for example, a breaker that is never tested to open).
- A message published outside the outbox (§3 "never").

## 3. Constraints

- **Deploy-ready, never deployed.** The services will not be deployed, but must be ready to be (stated by the user). **Only what changes between environments is an environment variable** (user decision): database and broker URLs, base URLs of other services, secrets, ports, `NODE_ENV` and `LOG_LEVEL`. `config.ts` validates them with Zod at startup and refuses to start if one is missing or invalid; production has no defaults for URLs or secrets. Each one gets a line in `.env.example` and in `docker-compose.yml`. Tuning values (timeouts, breaker thresholds, relay and job intervals and batch sizes, exchange and queue names) are **named constants in code**, in one place per adapter, not env vars. No secrets in code or images; containers run as non-root; stack traces are never returned in production.
- Stack fixed by the 11-28 design: Node 24, TypeScript, Express 5, Zod 4, Prisma 7 on PostgreSQL (one database per service), pino, Vitest, npm workspaces, Docker Compose.
- Domain code style (team decision): classic DDD rich aggregates, one file per command or query, object-oriented, domain classes grouped into files by meaning.
- Broker: **RabbitMQ**. The team understands Group 4 chose it, but this still has to be confirmed with Group 4 (Q1). Only `adapters/messaging` knows the broker, so a change to Pulsar would replace that one folder.
- CI (GitHub Actions) runs format, lint, typecheck, build and tests with coverage on every PR. Integration tests that need PostgreSQL must run in CI.
- Prisma 7 requires a driver adapter (`@prisma/adapter-pg`) and a `prisma.config.ts`. The generated client goes to a path inside the service, not `node_modules`.
- The `@prisma/client` and `prisma` dependency changes already in the working tree are part of PR 1.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Only the base for endpoints (DB, auth, validation, wiring); patterns later | Fastest to unblock the team, but the patterns get fitted in late, under deadline pressure, into code already written | Rejected |
| B | A, plus outbound clients with breakers, the outbox relay skeleton and OpenAPI; messaging later | Covers the report's minimum, but leaves the broker for later even though the decision is (believed) taken | Rejected once RabbitMQ was known |
| **C** | **B, plus the RabbitMQ adapter, the consumer and the mocks of Groups 1, 3 and 5, in four PRs** | **Largest, but one person owns it while the others write endpoints. PR 1 alone unblocks them** | **Chosen** |

On top of C, who writes the repositories was a separate question:

| | Option | Decision |
|---|---|---|
| **1** | **Infrastructure owner writes both repositories (all queries the issues need) in PR 1** | **Chosen.** Two small repositories. Optimistic concurrency and the outbox transaction are written once, by one person. Endpoint authors code against `ports.ts` until PR 1 merges. |
| 2 | Each endpoint author adds the repository methods they need | Rejected: several people would edit one file at the same time, and the `version` check would be written several times. |

## 5. Design

**One pull request, built in four phases** (user decision, 2026-12-05: the infrastructure tasks go into a single PR that grows as they are done). The phases keep the names "PR 1" to "PR 4" below. Phase 1 is the priority. Scope reduced to the **Event service only** (user decision, same day): a teammate is building the Promoter service's persistence and HTTP layer.

### PR 1: persistence and inbound HTTP (unblocks the endpoints)

**Prisma, per service** (`services/<svc>/prisma/`, `prisma.config.ts`)

- Promoter: table `promoter` (`promoter_id` PK text, `tax_id` unique, `contact_email`, `version` int, `created_at`, `updated_at`).
- Event: table `event`, with the columns of `EventSnapshot` (timestamps `timestamptz`, `status` and `category` as Postgres enums or checked text: the builder chooses), `version`, `created_at` and `updated_at`. Indexes for `findEvents` (status, category, city, start date), for `listMyEvents` (promoter) and for the `BookingCancelled` lookup (reservation id).
- Event: table `outbox` (`id` uuid PK = the message's `messageId`, `type`, `routing_key`, `payload` jsonb, `occurred_at`, `published_at` nullable, `attempts` int, `last_error` nullable). Partial index on unpublished rows.
- Event: table `processed_message` (`message_id` PK, `processed_at`).
- One initial migration per service, committed. npm scripts: `db:migrate` (dev), `db:deploy` (Compose and CI), `db:generate`.
- Compose: the API containers run `prisma migrate deploy` before starting (an entrypoint step or a one-off `migrate` service: the builder chooses).

**Ports and repositories**

- `application/ports.ts` in each service declares what the application needs:
  - Promoter: `PromoterRepository` with `findById`, `findByTaxId`, `add` (insert, `version` 0) and `update` (save only if the stored `version` matches, then increment it). Saving the wrong version throws `ConcurrencyConflictError` (an application error mapped to 409).
  - Event: `EventRepository` with `findById`, `add`, `update` (same version rule), and the read queries the issues need: `search(filters, page)` for `findEvents`, `listByPromoter(promoterId, page)` for `listMyEvents`, `findByReservationId` for `BookingCancelled`, and `findEndedPublished(now, limit)` for the Event Ends job, and `hasCompletedEventAt(promoterId, placeId)` for `getReviewEligibility` (spec: at least one COMPLETED event of that user at that venue). The exact filters come from issues #15 and #16 and spec §4.1. Every write to an event, including the refresh of `placeName`/`city` from Group 5, goes through the version-checked `update` (designer's call: one write path, so no change can bypass the version check).
  - Event: `Outbox` with `add(messages)`.
  - Event: `UnitOfWork` with `run(work: (tx: { events: EventRepository; outbox: Outbox; processedMessages: ProcessedMessages }) => Promise<T>)`. Every command that changes an event and emits a message calls `unitOfWork.run(...)`, so both writes share one Prisma interactive `$transaction`. This answers the 11-28 design's open question on how the two ports share a transaction.
- `adapters/db/` holds the Prisma implementations, a `prisma-client.ts` factory (driver adapter, connection URL from config), and the mapping `toSnapshot`/`fromSnapshot` ↔ rows.
- Mapping domain events to integration events: `application/integration-events.ts` (Event service) turns each `DomainEvent` into a message `{ header, payload }` validated by its schema in `@group2/contracts`. This needs the six message schemas, so **the message schemas move into PR 1** (they are plain Zod files in `packages/contracts`).

**Inbound HTTP** (`adapters/http/`, per service)

- `auth.ts`: `requireUser` middleware. It reads `X-User-Id` into `res.locals.userId` (401 problem+json if missing or empty), and `X-Service-Name` into `res.locals.serviceName` when present. Routes declare which caller they accept: user, service, or either. `getTaxId` needs "service only, from an allowed list" (spec §2.1).
- `validate.ts`: `validate({ body?, params?, query? })` middleware. It parses with Zod and puts the typed values in `res.locals`. A failure becomes 400 problem+json with an `errors` array of `{ path, message }`.
- `problem.ts` (extended): it maps `DomainError` by `kind` (validation→400, forbidden→403, not_found→404, conflict→409), `ConcurrencyConflictError`→409, and `DependencyUnavailableError` (PR 2)→503. The error's `code` becomes the problem `type` as `urn:group2:problem:<code>`.
- `main/api.ts` becomes the composition root. It builds the Prisma client, the repositories and the use cases, passes `registerRoutes` to `createApp`, adds a `database` readiness check (`SELECT 1`), and disconnects Prisma on shutdown.
- `config.ts`: `DATABASE_URL` becomes required.

**Example for the endpoint authors**

- One small example route per service, with its command or query file and tests, showing the whole pattern: router → `requireUser` → `validate` → use case → response. Plus a short "How to add an endpoint" section in each service's README. The example must not be one of issues #2–#16. A suitable choice is a trivial internal read; otherwise a test-only route in the integration tests shows the same thing.

**Tests**

- Integration tests run against a real PostgreSQL started by **Testcontainers** (`@testcontainers/postgresql`), with migrations applied once per test file. Docker is available on GitHub's Ubuntu runners, so CI needs no change beyond longer timeouts. Repository tests cover: round-trip save/load, `taxId` uniqueness, version conflict, outbox rows written in the same transaction (and rolled back with it).
- Unit tests for `auth`, `validate` and the error mapping, with supertest.

**ADRs added by PR 1**: the `docs/adr/` folder, a template, and the six ADRs of §6.

### PR 2: outbound HTTP clients and mocks (resilience pattern 1)

- `adapters/clients/http-client.ts` (in each service that calls out; today only the Event service). A base built on `fetch`:
  - **Timeout** on every call (`AbortSignal.timeout`, a constant per client; the existing `HTTP_TIMEOUT_MS` env var is removed).
  - **Circuit breaker**, one per downstream: `opossum`, with error threshold, reset timeout and volume threshold as constants. While the breaker is open, calls fail at once.
  - It forwards `X-Request-Id`, and sends `X-Service-Name: events`.
  - A timeout, a network error, a 5xx or an open breaker all become `DependencyUnavailableError(dependency)`, which maps to **503**. A 4xx from the dependency is translated by the specific client (for example, a Group 5 booking refusal is passed on as 409 or 422, §7).
  - Breaker state changes are logged, and exported as metrics in PR 4.
- Clients behind ports in `application/ports.ts`: `PromoterClient` (`isPromoter(userId)`), `PlacesClient` (venue, booking, rebooking, cancel booking), `TicketsClient` (tickets sold), `ReviewsClient` (rating). Each client translates the other group's JSON into our value objects (anti-corruption layer, §9).
- Endpoints still pending at Groups 1 and 3 (Q2, Q3) get a client shaped on our best guess, isolated in one file each.
- `mocks/`: a single small Express process (a new workspace) faking Groups 1, 3 and 5. A header or query flag makes it slow or fail, to demonstrate the breaker. It is added to Compose. It also has a dev-only endpoint that publishes a `BookingCancelled` to the local broker, so the consumer can be shown end to end. Nobody else owns the mocks: `mocks/` has only a README and no issue exists for it (checked 2026-12-05).
- The spec makes Rebooking a single flow shared by `bookPlace`, `updateEvent` and `postponeEvent` (§4.3 of the spec): the `replacesBookingId` request, retrying the save after a 201, recovery with `GET /bookings?eventId=` and, for a first booking only, the compensating `DELETE`. **Owner: infrastructure, PR 2 (see §9).**
- Tests: a client against a local stub server that is slow (timeout → 503), down (→ 503), and failing repeatedly (breaker opens; the next call fails without a request; it closes again after the reset timeout).

### PR 3: messaging with RabbitMQ (resilience pattern 2 and the idempotent consumer)

- `packages/contracts`: the six message schemas (done in PR 1) plus exchange and routing-key constants. Per the spec: we publish on our exchange (name per spec §4.2) and consume `BookingCancelled` from exchange `places`.
- `adapters/messaging/` (Event service), with `amqplib`:
  - a connection manager that reconnects with backoff. It asserts the exchanges `events` and `places` as `topic` exchanges (assert is a no-op if they exist with the same type; exchange names and type are constants in `packages/contracts`, so if Group 4's broker declares them differently one file changes), and declares and binds our own queue and dead-letter queue. The demo runs on our local Compose RabbitMQ; a shared Group 4 broker is a config change (`BROKER_URL`);
  - `RabbitPublisher` implements a `MessagePublisher` port, using **publisher confirms**;
  - `BookingCancelledConsumer`: validates the message with its contract schema; an invalid message is rejected without requeue, to a dead-letter queue; a valid one runs `handle-booking-cancelled`, then is acked.
- **Transactional outbox relay** (`main/worker.ts` + `application/` or `adapters/messaging/outbox-relay.ts`). It polls unpublished outbox rows in batches (`SELECT … FOR UPDATE SKIP LOCKED`), publishes each with a confirm, and marks it published. On failure it increments `attempts`, records `last_error`, and retries on the next poll with a backoff. The interval and batch size are constants.
- **Idempotent consumer**: `handle-booking-cancelled` (issue owner: infrastructure, because no endpoint issue covers it) checks and inserts the `processed_message` row in the same `UnitOfWork` as the state change. A repeat delivery is acked and skipped.
- **Event Ends job**: a timer in the worker. It finds PUBLISHED events whose end has passed and completes each through `complete-event` (one transaction each). Interval is a constant.
- The worker gets a small HTTP server for `/health/*` and `/metrics` only, so Compose can health-check it.
- Tests: the relay against Testcontainers PostgreSQL and RabbitMQ (`@testcontainers/rabbitmq`). It publishes pending rows, leaves a failed row for retry, and two relays do not publish the same row twice. The consumer: a duplicate message acts once; an invalid message is dead-lettered.

### PR 4: observability, OpenAPI and the pattern issues

> **Superseded in part on 2026-12-06** by §9 "Phase 4 patterns": #20 becomes a fallback, the outbox is reported as a messaging pattern, and observability gets a real backend (Prometheus, Tempo, Loki, Grafana). OpenAPI moves to its own plan. The bullets below are kept for history.

- **Metrics** (observability pattern 3, optional but cheap): `prom-client` in both services and the worker. Default process metrics; an HTTP request counter and duration histogram labelled by method, route template and status; breaker state per dependency; outbox backlog size and publish failures; consumer messages processed, duplicate or invalid. Exposed at `GET /metrics`.
- **OpenAPI**: request and response schemas of every route are registered with `zod-openapi` (Zod 4 compatible; the builder may pick `@asteasolutions/zod-to-openapi` instead if it fits better). A script `npm run openapi` writes `openapi/promoter-service.yaml` and `openapi/event-service.yaml`; CI fails if the committed files are out of date. Each endpoint author registers their own route's schemas: PR 4 provides the registry and the example.
- Fill issues #17–#20 with the specification of each pattern (problem, solution, where it lives, how it is tested), and add links to the code and tests:
  - #19 Resilience 1: **Timeout + circuit breaker** on outbound calls (PR 2).
  - #20 Resilience 2: **Transactional outbox** with a retrying relay (PRs 1 and 3). The idempotent consumer is written up alongside as a supporting pattern.
  - #17 Observability 1: **Health check API**, liveness and readiness with dependency checks (exists; readiness gets real checks in PRs 1 and 3).
  - #18 Observability 2: **Log aggregation / structured logging with correlation id**. pino JSON logs; `X-Request-Id` accepted or generated, returned, and propagated to outbound calls and into outbox messages, so one request can be followed across services. **Application metrics** are written up as a third pattern if they land.

### Sequencing with the endpoint authors

- Until PR 1 merges, endpoint authors write their command or query against `ports.ts` with in-memory fakes in unit tests. Therefore `ports.ts` (both services) is pushed **first**, as an early draft PR or the first commit of PR 1, so the team can see it.
- After PR 1, routes plug in through `registerRoutes`. Each endpoint PR touches only its own files, plus one line in the router index.
- Endpoints that call other groups (#6 createEvent, #7, #9–#12) need the PR 2 clients. Until then they code against the client ports with fakes.

## 6. Architecture decision records (`docs/adr/`)

- Format: short MADR-style files, `NNNN-kebab-title.md`, with Status, Context, Decision, Alternatives considered, Consequences. Plus a `README.md` index and a `0000-template.md`.
- **Only decisions worth recording get an ADR** (user decision): a real choice between alternatives, with lasting consequences, that is hard to reverse or that the report must justify. Things fixed by the course or the spec, library picks and conventions do not get one.
- Backfilled in PR 1:
  1. Monorepo with npm workspaces and a shared contracts package (polyrepo considered, §4 of the 11-28 design)
  2. Classic DDD rich aggregates in hexagonal layers (a rules-only domain was tried and rejected)
  3. API and worker as two processes from one image, with exactly one worker
  4. Security model: trusting the Gateway's identity headers, with per-route caller rules
  5. Transactional outbox, written through a unit of work (PR 3 extends it with the relay)
  6. Optimistic concurrency with a `version` column
- Added later by the PR that takes the decision: timeout + circuit breaker on outbound calls (PR 2); idempotent consumer (PR 3).
- `docs/README.md` links the ADR index.

## 7. Decided by the user vs. by the designer

**User decisions**: approach C; the infrastructure owner writes the repositories; RabbitMQ (to confirm with Group 4); an ADR folder in `docs/`; deploy-ready but never deployed, with only environment-specific values as env vars; security limited to what the spec requires (§9).

**Designer's calls** (open to correction): the PR split and order; libraries (`opossum`, `amqplib`, `prom-client`, `zod-openapi`, Testcontainers); `UnitOfWork` as the transaction mechanism; the choice of patterns for #17–#20; a single process for the mocks; message schemas moved into PR 1; the infrastructure owner implementing `handle-booking-cancelled` and the Event Ends job.

## 8. Gaps found while designing

- **No GitHub issue exists for `getEventRating` (`GET /events/{eventId}/rating`) or `getReviewEligibility` (`GET /events/review-eligibility`)**, both in spec §4.1. They need issues (and owners) like #2–#16. PR 1 includes the repository query for eligibility; PR 2 the `ReviewsClient` for the rating.
- No issue covers `handle-booking-cancelled`, `complete-event`, the outbox relay or the mocks. They are in PRs 2–3 here; issues should be opened for them so the GitHub board shows the work.

## 9. Decisions taken after review

- **Security (user decision, 2026-12-05).** PR 1 implements only what the spec requires: per-route caller rules in `adapters/http/auth.ts` (`X-User-Id` required on user routes → 401; `getTaxId` accepts the owner or service `tickets`; `getReviewEligibility` accepts service `reviews` only → 403 otherwise; allowed service names are constants). Ownership checks already live in the aggregates. Already in place and to be cited in the report: non-root containers (`USER node`), no stack traces in error responses, `express.json()` body limit. An ADR records the trust model (Gateway authenticates; services trust its headers). **Not done:** `helmet` (browser-oriented headers, little value for a JSON API behind a Gateway) and rate limiting (the Gateway's job). **Possible later improvement:** a shared service secret (env var) checked on service routes, only if Group 4 says services reach us without the Gateway or the Gateway does not strip client-sent `X-Service-Name`.
- **Rebooking (designer's recommendation, taken as accepted).** The infrastructure owner writes the shared Rebooking/booking flow in PR 2, as one application service in `application/` used by `bookPlace`, `updateEvent` and `postponeEvent`: the `replacesBookingId` request, retry of the save after a 201 (reload the event and reapply on a version conflict), recovery with `GET /bookings?eventId=`, and the compensating `DELETE` for a first booking only. Those three endpoints code against its interface until PR 2 merges.
- **Phase 4 patterns (user decisions, 2026-12-06).** Event service only; the promoter-service is Daniel's.
  - **The outbox is not a resilience pattern in the report.** It stays in the code and is written up as a messaging pattern (Richardson: transactional messaging), together with the idempotent consumer.
  - **#20 Resilience 2: Fallback.** The spec already asks for one (§2.2 rules, §5.6): on owner reads, the place name and city are refreshed from Group 5 (Places), and **if Places is down the stored copy is returned**. The infrastructure owner writes this as one application service, `PlaceCopyRefresh`, used by the owner reads (`getEventDetails` by the owner, `listMyEvents`), like `BookingFlow` is for the booking commands. Every fallback is logged and counted.
  - **#19 Resilience 1:** timeout + circuit breaker, unchanged (ADR 0007).
  - **#17 Observability 1: Health check API**, unchanged.
  - **#18 Observability 2: Application metrics.** `prom-client` on `GET /metrics` in the API and the worker, scraped by **Prometheus**. Metrics: default process metrics, HTTP requests and duration by route template, breaker state and dependency calls, fallbacks, outbox backlog and publishes, consumed messages by outcome.
  - **Observability 3: Distributed tracing** with **OpenTelemetry**, used for traces only (metrics stay with `prom-client`). Auto-instrumentation covers HTTP in and out, Express, pg and pino. Messaging is traced by hand: the outbox row stores the W3C trace context, so the relay's publish continues the request's trace, and the consumer continues the trace carried in the message headers. The backend is **Tempo**. Jaeger was rejected because it has its own UI and no link to the logs.
  - **Observability 4: Log aggregation.** pino JSON logs, which carry `trace_id`/`span_id`, are collected from the containers by **Grafana Alloy** into **Loki**.
  - **Grafana** for the event service only, with datasources and one dashboard provisioned from files. Logs link to traces and traces to logs.
  - **node-exporter was rejected.** It measures the host, which under Docker Desktop is the WSL VM, not the service; process metrics come from `prom-client`. cAdvisor is not included.
  - The stack runs in `docker-compose.yml` with the services, so one `docker compose up` starts it (it first lived in a separate overlay file, merged on 2026-12-11, see ADR 0009). The only new env vars are `OTEL_EXPORTER_OTLP_ENDPOINT` (tracing is off when it is unset) and `OTEL_SERVICE_NAME` (optional, names the service in the traces).
  - OpenAPI is split into its own plan.

## 10. Left to the builder

- Exact column types, Postgres enums vs checked text, and index details.
- How migrations run in Compose (entrypoint step vs a one-off service).
- Values of the breaker thresholds, timeouts, relay interval, batch size and backoff (constants).
- The example route used in PR 1.
- Exchange, queue and dead-letter names where the spec does not fix them.
- Whether to add OpenTelemetry tracing as an extra observability pattern, if time remains after PR 4.
