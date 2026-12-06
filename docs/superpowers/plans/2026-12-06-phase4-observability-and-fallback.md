# Phase 4 (fallback, metrics, tracing, log aggregation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The event service implements its second resilience pattern (a fallback to the stored place copy) and three observability patterns with real backends: application metrics in Prometheus, distributed tracing in Tempo, and log aggregation in Loki, all viewed in one provisioned Grafana.

**Architecture:** A port `FallbackRecorder` and an application service `PlaceCopyRefresh` (next to `BookingFlow`) hold the fallback. Everything that knows `prom-client` or OpenTelemetry lives in `src/adapters/observability/`. The only exception is the tracing bootstrap `src/main/telemetry.ts`, loaded with `node --import` before the app. `ServiceMetrics` (one `prom-client` registry per instance) is injected into the HTTP app, `ResilientHttpClient`, the outbox relay and the consumer. `MessageTracing` carries the W3C trace context across the outbox row and the AMQP headers. The backends run from `docker-compose.observability.yml`, layered on the normal Compose file, with their configuration under `observability/`.

**Tech Stack:** Node 24, TypeScript (NodeNext ESM, `.js` suffixes), Express 5, `prom-client` (latest major), OpenTelemetry JS (`@opentelemetry/api`, `@opentelemetry/sdk-node`, `@opentelemetry/exporter-trace-otlp-http`, `@opentelemetry/instrumentation-{http,express,undici,pg,pino}`; for tests `@opentelemetry/sdk-trace-base`, `@opentelemetry/context-async-hooks`, `@opentelemetry/core`), Prisma 7, Vitest, Testcontainers. Containers: `prom/prometheus` v3, `grafana/tempo` 2.x, `grafana/loki` 3.x, `grafana/alloy` v1.x, `grafana/grafana:13.2.7` (already pulled on this machine). Pin every image to an exact tag.

**Spec:** `docs/2026-12-05-infrastructure-design.md` §9 "Phase 4 patterns (user decisions, 2026-12-06)". Spec of record for the fallback: `G2_d1.pdf` §2.2 (owner reads refresh the place copy; "if Group 5 (Places) is down the stored copy is returned") and §5.6.

## Global Constraints

- Event service, `observability/`, Compose files and docs only. Do not touch `services/promoter-service/`, and never stage its uncommitted `package.json` change: stage files by path.
- Layers: `domain/` imports nothing new. `application/` gets only the `FallbackRecorder` port and `PlaceCopyRefresh`, with no `prom-client` and no `@opentelemetry/*`. `prom-client` and `@opentelemetry/*` appear only in `src/adapters/observability/`, `src/main/` and tests.
- **Every `ServiceMetrics` owns its own `Registry`.** Never use prom-client's global `register`, so tests can create many instances without "metric already registered".
- **Only environment-specific values are env vars.** New: `OTEL_EXPORTER_OTLP_ENDPOINT` (optional URL; tracing is off when it is unset) and `OTEL_SERVICE_NAME` (optional; default `event-service`). Metric names, buckets, scrape intervals and ports are constants or config files.
- **Tracing off must mean no behaviour change.** With no SDK registered, `@opentelemetry/api` is a no-op: no trace context is stored and no AMQP header is added.
- Route labels are route templates (`/events/:eventId`), never raw URLs; an unmatched request is labelled `unmatched`.
- Coverage ≥ 70% per workspace. Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Verify each task from the repo root with `npm run format:check && npm run lint && npm run typecheck` and the task's tests. Database and broker tests need Docker (Testcontainers), so run them **without** `SKIP_DB_TESTS`. This machine's containers cannot reach HTTPS, so **event-service images cannot be built locally**. Task 7 says what to verify instead.

## Review Focus

1. **Places is down or its breaker is open during an owner read.** Expected: the read answers with the stored place name and city, with no 503, one warn log and one fallback counted. Test: Task 3 "Places unavailable: returns the stored copy and records a fallback", and the integration test against the mocks with `places` set to `fail`.
2. **Tracing disabled (no `OTEL_EXPORTER_OTLP_ENDPOINT`).** Expected: outbox rows get `trace_context = NULL`, the relay publishes them with no `traceparent` header, and the consumer handles messages exactly as before. Test: Task 6 "relays a row without trace context" and "capture returns null when no span is active".
3. **A message without `traceparent`, or with a malformed one**, from Group 5 or an old outbox row. Expected: a new root span and normal processing, never a rejected or dead-lettered message. Test: Task 6 "consumeSpan with a malformed traceparent starts a root span".
4. **Requests to random unknown paths.** Expected: `route="unmatched"`, so metric cardinality does not grow with the URLs. Test: Task 1 "unknown paths share the unmatched label".
5. **A command saves the same event while an owner read refreshes its place copy** (version conflict). Expected: the reader still gets an answer (the copy it loaded), not a 409. Test: Task 3 "version conflict on save: returns the loaded event".

---

### Task 1: `ServiceMetrics`, HTTP metrics and `/metrics`; JSON logs in containers

**Files:**
- Create: `services/event-service/src/adapters/observability/metrics.ts`
- Modify: `services/event-service/src/adapters/http/app.ts`, `services/event-service/src/shared/logger.ts`, `services/event-service/src/main/api.ts`, `services/event-service/package.json` (add `prom-client`)
- Test: `services/event-service/test/unit/observability/metrics.test.ts`, `services/event-service/test/integration/metrics-endpoint.test.ts`

**Interfaces:**
- Produces, in `metrics.ts`:
  ```ts
  export type CallOutcome = 'success' | 'failure' | 'rejected';
  export class ServiceMetrics implements FallbackRecorder {   // FallbackRecorder: Task 3; add `implements` there
    constructor(options?: { collectDefaults?: boolean });     // default true: collectDefaultMetrics({ register: this.registry })
    readonly registry: Registry;
    observeHttpRequest(method: string, route: string, status: number, seconds: number): void;
    render(): Promise<{ contentType: string; body: string }>;
  }
  ```
  Metrics in this task: `http_requests_total{method,route,status_code}` (Counter) and `http_request_duration_seconds{method,route,status_code}` (Histogram, buckets `[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]`).
- Produces: `AppDeps.metrics?: ServiceMetrics`. When it is given, `createApp` records every request and serves `GET /metrics`.

- [ ] **Step 1: Write the failing tests**

`metrics.test.ts`:
- `observeHttpRequest counts and times by route template`: after two `observeHttpRequest('GET', '/health/live', 200, 0.01)`, `(await m.render()).body` contains `http_requests_total{method="GET",route="/health/live",status_code="200"} 2`.
- `two instances do not share a registry`: `new ServiceMetrics()` twice does not throw, and a count on one is absent from the other.

`metrics-endpoint.test.ts` (supertest, `createApp({ logger, metrics })`):
- `GET /metrics returns Prometheus text`: status 200; `content-type` starts with `text/plain`; the body contains `process_cpu_user_seconds_total`.
- `requests are labelled by route template`: after `GET /health/live`, `/metrics` contains `route="/health/live"`.
- `unknown paths share the unmatched label`: after `GET /nope/1` and `GET /nope/2`, `/metrics` contains `route="unmatched",status_code="404"} 2` and does not contain `/nope`.
- `routes mounted with a base path keep the template`: mount `registerRoutes: app => app.get('/events/:eventId', (_q, r) => r.json({}))`; after `GET /events/abc`, `/metrics` contains `route="/events/:eventId"`.
- `no metrics option, no /metrics route`: `createApp({ logger })` answers `GET /metrics` with 404.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test -w @group2/event-service -- metrics`
Expected: FAIL, because `metrics.ts` does not exist.

- [ ] **Step 3: Implement**

- `ServiceMetrics` as in Interfaces. `render()` returns `registry.contentType` and `await registry.metrics()`.
- `createApp`: when `metrics` is given, record from the existing `res.on('finish')` timing. Use the route `req.route ? req.baseUrl + req.route.path : 'unmatched'`, read at finish time. Register `GET /metrics` before `registerRoutes`.
- `logger.ts`: use pino-pretty only when `nodeEnv === 'development' && process.stdout.isTTY`. Otherwise write JSON with level names (`formatters: { level: (label) => ({ level: label }) }`), so Loki can parse logs from containers that run with `NODE_ENV=development`.
- `api.ts`: create one `ServiceMetrics` and pass it to `createApp`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test -w @group2/event-service -- metrics health`
Expected: PASS, and the existing health tests still pass.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/observability/metrics.ts services/event-service/src/adapters/http/app.ts services/event-service/src/shared/logger.ts services/event-service/src/main/api.ts services/event-service/package.json package-lock.json services/event-service/test/unit/observability/metrics.test.ts services/event-service/test/integration/metrics-endpoint.test.ts
git commit -m "feat(event): Prometheus metrics with per-route HTTP counters and /metrics; JSON logs in containers"
```

### Task 2: Circuit breaker and dependency-call metrics

**Files:**
- Modify: `services/event-service/src/adapters/clients/http-client.ts`, `services/event-service/src/adapters/observability/metrics.ts`, `services/event-service/src/main/api.ts`
- Test: `services/event-service/test/unit/clients/http-client.test.ts` (extend)

**Interfaces:**
- Consumes: `ServiceMetrics` (Task 1); `Dependency` and `BreakerState` (existing).
- Produces on `ServiceMetrics`:
  ```ts
  setBreakerState(dependency: Dependency, state: BreakerState): void;      // gauge circuit_breaker_state{dependency}: closed 0, half-open 1, open 2
  recordDependencyCall(dependency: Dependency, outcome: CallOutcome): void; // counter dependency_calls_total{dependency,outcome}
  ```
- Produces: `HttpClientOptions.metrics?: ServiceMetrics`.

- [ ] **Step 1: Write the failing tests** (in the existing file, using its server or fetch setup and a small breaker)
- `reports closed at construction`: the metrics contain `circuit_breaker_state{dependency="places"} 0`.
- `counts successes and failures`: one 200 and one 503 give `outcome="success"} 1` and `outcome="failure"} 1`.
- `open breaker: state 2 and rejected calls counted`: drive the breaker open with 5xx (volume threshold reached). The metrics show `circuit_breaker_state{dependency="places"} 2`, and the next call adds `outcome="rejected"`.
- `half-open after reset timeout`: with `resetTimeoutMs: 50`, after 60 ms the state is `1`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test -w @group2/event-service -- http-client`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement**

In the constructor, call `setBreakerState(dep, 'closed')`. The existing `open`, `halfOpen` and `close` handlers also update the gauge. Add opossum `success`, `failure` and `reject` handlers that call `recordDependencyCall`. Timeouts surface as `failure`, because the timeout is an `AbortSignal` inside the action. In `api.ts`, pass the shared `metrics` to the four `ResilientHttpClient`s.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test -w @group2/event-service -- http-client clients-against-mocks`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/clients/http-client.ts services/event-service/src/adapters/observability/metrics.ts services/event-service/src/main/api.ts services/event-service/test/unit/clients/http-client.test.ts
git commit -m "feat(event): circuit breaker state and dependency call metrics"
```

### Task 3: Fallback: `PlaceCopyRefresh` returns the stored place copy when Places is down (#20)

**Files:**
- Create: `services/event-service/src/application/place-copy-refresh.ts`
- Modify: `services/event-service/src/application/ports.ts`, `services/event-service/src/adapters/observability/metrics.ts`, `services/event-service/src/main/api.ts`, `services/event-service/src/application/README.md` (one paragraph, next to `BookingFlow`)
- Test: `services/event-service/test/unit/application/place-copy-refresh.test.ts`, `services/event-service/test/integration/place-copy-fallback.test.ts`

**Interfaces:**
- Consumes: `PlacesClient.getVenue`, `UnitOfWork`, `ApplicationLogger`, `Event.booking` (`PlaceBooking { placeId, placeName, city }`), `Event.refreshPlaceCopy(venue)`, `Event.eventId`, `DependencyUnavailableError`, `PlacesRefusedError`, `ConcurrencyConflictError`.
- Produces in `ports.ts`:
  ```ts
  /** Counts each time a dependency failure was answered with a fallback instead of an error. */
  export interface FallbackRecorder {
    recordFallback(dependency: Dependency, fallback: string): void;
  }
  ```
- Produces on `ServiceMetrics`: `recordFallback(...)` (counter `fallbacks_total{dependency,fallback}`), and `ServiceMetrics implements FallbackRecorder`.
- Produces in `place-copy-refresh.ts`:
  ```ts
  export class PlaceCopyRefresh {
    static readonly FALLBACK = 'stored-place-copy';
    constructor(places: PlacesClient, unitOfWork: UnitOfWork, fallbacks: FallbackRecorder, logger: ApplicationLogger);
    /** Owner reads (getEventDetails by the owner): the event with a fresh place copy, or the stored copy if Places is down. */
    refresh(event: Event): Promise<Event>;
    /** listMyEvents: same as refresh for each event, each distinct placeId fetched once; order kept. */
    refreshAll(events: Event[]): Promise<Event[]>;
  }
  ```

Rules (spec §2.2, §5.6):
- No booking: return the event unchanged, without calling Places.
- Venue name and city equal the stored copy: return the event unchanged, with no write.
- They differ: `unitOfWork.run`, which reloads by id, calls `refreshPlaceCopy`, runs `tx.events.update` and returns the fresh event. No outbox message, because the refresh records no domain event. If the reload finds nothing, return the loaded event.
- `DependencyUnavailableError` from `getVenue`: return the loaded event, log `warn({ eventId, dependency: 'places' }, 'Places unavailable; returning the stored place copy')` and call `recordFallback('places', PlaceCopyRefresh.FALLBACK)` once per event.
- `PlacesRefusedError` (unknown venue): return the loaded event and log a warn, but **do not** count it as a fallback, because it is not an outage.
- `ConcurrencyConflictError` on save: return the loaded event. Any other save error propagates.

- [ ] **Step 1: Write the failing unit tests** (in-memory fakes in the test file; events from `test/support/events.ts`)
- `no booking: no call to Places`
- `same name and city: no write`
- `changed copy: saves and returns the refreshed event`: the result's `booking.placeName` is the new name and the fake repository saw one `update`.
- `Places unavailable: returns the stored copy and records a fallback`: the result's `booking.placeName` is the old name, `recordFallback` was called with `('places', 'stored-place-copy')`, and there was one warn.
- `unknown venue: returns the stored copy without counting a fallback`
- `version conflict on save: returns the loaded event`
- `refreshAll fetches each placeId once and keeps order`: three events at two venues give two `getVenue` calls, and the results come back in input order.
- `refreshAll with Places down returns every stored copy`: there is one fallback recorded per event.

- [ ] **Step 2: Write the failing integration test** in `place-copy-fallback.test.ts`. It uses the real `HttpPlacesClient` + `ResilientHttpClient` against `createMockApp()` (see `clients-against-mocks.test.ts`), with a fake `UnitOfWork` and a real `ServiceMetrics`.
- `Places set to fail: the owner read gets the stored copy and fallbacks_total counts it`: `PUT /__mock/faults/places` with `{ "mode": "fail" }`, then `refresh(event booked at PORTO_500)`. The result keeps the stored name, and the metrics contain `fallbacks_total{dependency="places",fallback="stored-place-copy"} 1`.
- `breaker open: still the stored copy, answered without waiting for the timeout`: open the breaker, then check that `refresh` resolves in under 100 ms.

- [ ] **Step 3: Run the tests and confirm they fail**

Run: `npm test -w @group2/event-service -- place-copy`
Expected: FAIL, because `place-copy-refresh.ts` does not exist.

- [ ] **Step 4: Implement** per the Interfaces and Rules above. In `api.ts`, build `const placeCopyRefresh = new PlaceCopyRefresh(places, unitOfWork, metrics, logger)` and add it to the `void` list and to the commented router example, so the `getEventDetails` and `listMyEvents` authors find it. In the application README, add: "owner reads call `placeCopyRefresh.refresh(event)` / `refreshAll(events)` before mapping the response; public reads never call Places."

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npm test -w @group2/event-service -- place-copy`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add services/event-service/src/application/place-copy-refresh.ts services/event-service/src/application/ports.ts services/event-service/src/application/README.md services/event-service/src/adapters/observability/metrics.ts services/event-service/src/main/api.ts services/event-service/test/unit/application/place-copy-refresh.test.ts services/event-service/test/integration/place-copy-fallback.test.ts
git commit -m "feat(event): fallback to the stored place copy when Places is down (PlaceCopyRefresh)"
```

### Task 4: Worker metrics: outbox relay, backlog, consumer and `/metrics` on the worker

**Files:**
- Modify: `services/event-service/src/adapters/observability/metrics.ts`, `services/event-service/src/adapters/messaging/outbox-relay.ts`, `services/event-service/src/adapters/messaging/booking-cancelled-consumer.ts`, `services/event-service/src/main/worker.ts`
- Test: `services/event-service/test/integration/messaging/outbox-relay.test.ts`, `services/event-service/test/integration/messaging/booking-cancelled-consumer.test.ts` (extend both)

**Interfaces:**
- Produces on `ServiceMetrics`:
  ```ts
  recordOutboxPublish(outcome: 'published' | 'failed'): void;  // counter outbox_publish_total{outcome}
  trackOutboxBacklog(count: () => Promise<number>): void;     // gauge outbox_pending_messages, async collect()
  recordConsumed(queue: string, outcome: string): void;       // counter messages_consumed_total{queue,outcome}
  ```
  Consumer outcomes: `invalid` (bad JSON or contract), `failed` (handler threw), otherwise the handler's string result (`duplicate`, `unknown-booking`, …), or `handled` if the result is not a string.
- Produces: an optional last constructor parameter `metrics?: ServiceMetrics` on `OutboxRelay` (after `clock`) and on `BookingCancelledConsumer`. Existing call sites keep working.

- [ ] **Step 1: Write the failing tests**
- Relay: `counts published and failed publishes`: with the existing failing-publisher setup, the metrics show `outbox_publish_total{outcome="published"}` and `{outcome="failed"}` with the right counts.
- Relay: `backlog gauge reads pending rows`: with three unpublished rows, after `metrics.trackOutboxBacklog(() => prisma.outboxMessage.count({ where: { publishedAt: null } }))` the output contains `outbox_pending_messages 3`.
- Consumer: `counts outcomes`: one valid message, the same message again and one invalid message give `outcome="handled"` (or the handler's result string), `outcome="duplicate"` and `outcome="invalid"`, each 1, with `queue` = `TOPOLOGY.bookingCancelledQueue`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test -w @group2/event-service -- outbox-relay booking-cancelled-consumer`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement.** In `worker.ts`, create one `ServiceMetrics`, pass it to the relay, the consumer and `createApp({ ..., metrics })`, and register the backlog count.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test -w @group2/event-service -- outbox-relay booking-cancelled-consumer`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/observability/metrics.ts services/event-service/src/adapters/messaging/outbox-relay.ts services/event-service/src/adapters/messaging/booking-cancelled-consumer.ts services/event-service/src/main/worker.ts services/event-service/test/integration/messaging/outbox-relay.test.ts services/event-service/test/integration/messaging/booking-cancelled-consumer.test.ts
git commit -m "feat(event): outbox and consumer metrics; /metrics on the worker"
```

### Task 5: OpenTelemetry bootstrap (`--import` preload)

**Files:**
- Create: `services/event-service/src/main/telemetry.ts`
- Modify: `services/event-service/src/config.ts`, `services/event-service/src/main/api.ts`, `services/event-service/src/main/worker.ts`, `services/event-service/package.json` (deps; the `start` and `start:worker` scripts), `services/event-service/Dockerfile` (`CMD`), `docker-compose.yml` (`event-api` and `event-worker` `command`), `.env.example`
- Test: `services/event-service/test/unit/config.test.ts` (extend)

**Interfaces:**
- Produces: `telemetry.ts` runs at import time and exports `shutdownTelemetry(): Promise<void>`, which resolves at once when tracing is off. `api.ts` and `worker.ts` import it and `await` it in `shutdown()` before `process.exit`. It is the same module instance as the preload, because ESM caches it by URL.
- Produces in `config.ts`: `OTEL_EXPORTER_OTLP_ENDPOINT` as an optional URL where an empty string counts as unset (preprocess `''` → `undefined`, then `z.url().optional()`), and `OTEL_SERVICE_NAME: z.string().min(1).optional()`.

Behaviour of `telemetry.ts`:
- If `process.env.OTEL_EXPORTER_OTLP_ENDPOINT` is unset or empty, do nothing.
- Otherwise:
  1. `register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)` from `node:module`. This is the ESM hook, and it must come before the app modules load.
  2. Start a `NodeSDK` with `serviceName: process.env.OTEL_SERVICE_NAME ?? 'event-service'` and `traceExporter: new OTLPTraceExporter()`, which reads the endpoint env var and appends `/v1/traces`.
  3. Instrumentations: `HttpInstrumentation` (ignore incoming `/health/*` and `/metrics`), `ExpressInstrumentation`, `UndiciInstrumentation` (outbound `fetch`), `PgInstrumentation`, and `PinoInstrumentation({ disableLogSending: true })`, which adds `trace_id` and `span_id` to log lines. No metrics reader.
- Commands become `node --import ./dist/main/telemetry.js dist/main/api.js` (and `worker.js`) in the Dockerfile, Compose and the npm `start` scripts. Do not set `OTEL_*` in `docker-compose.yml`; Task 7's override file sets them.

- [ ] **Step 1: Write the failing config tests**: `accepts a missing OTLP endpoint`; `treats an empty OTLP endpoint as unset`; `rejects an OTLP endpoint that is not a URL`.
- [ ] **Step 2: Run them and confirm the second fails**

Run: `npm test -w @group2/event-service -- config`

- [ ] **Step 3: Implement** as described above. In `.env.example`, add a commented `# OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`, with a comment that `docker-compose.observability.yml` sets it inside Compose.

- [ ] **Step 4: Verify**

Run: `npm run build -w @group2/event-service`, then from `services/event-service`:
- `node --import ./dist/main/telemetry.js -e "console.log('off')"` prints `off`.
- `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 node --import ./dist/main/telemetry.js -e "require('node:http').get('http://example.invalid').on('error',()=>console.log('on'))"` prints `on` and exits without crashing. An export failure is only logged.
- Also: `npm test -w @group2/event-service -- config` passes.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/main/telemetry.ts services/event-service/src/main/api.ts services/event-service/src/main/worker.ts services/event-service/src/config.ts services/event-service/package.json package-lock.json services/event-service/Dockerfile docker-compose.yml .env.example services/event-service/test/unit/config.test.ts
git commit -m "feat(event): OpenTelemetry tracing bootstrap, off unless OTEL_EXPORTER_OTLP_ENDPOINT is set"
```

### Task 6: Trace context through the outbox, the relay and the consumer

**Files:**
- Create: `services/event-service/src/adapters/observability/tracing.ts`, `services/event-service/prisma/migrations/20261206120000_outbox_trace_context/migration.sql` (`ALTER TABLE "outbox" ADD COLUMN "trace_context" JSONB;`), `services/event-service/test/support/tracing.ts`
- Modify: `services/event-service/package.json` (devDependencies `@opentelemetry/sdk-trace-base`, `@opentelemetry/context-async-hooks`, `@opentelemetry/core`), `services/event-service/prisma/schema.prisma` (`traceContext Json? @map("trace_context")` on `OutboxMessage`), `services/event-service/src/adapters/db/prisma-outbox.ts`, `services/event-service/src/adapters/messaging/outbox-relay.ts`, `services/event-service/src/adapters/messaging/rabbit-publisher.ts`, `services/event-service/src/adapters/messaging/booking-cancelled-consumer.ts`
- Test: `services/event-service/test/unit/observability/tracing.test.ts`, plus extensions of `test/integration/messaging/outbox-relay.test.ts` and `booking-cancelled-consumer.test.ts`

**Interfaces:**
- Produces in `tracing.ts`:
  ```ts
  export type TraceCarrier = Record<string, string>;
  export class MessageTracing {
    /** W3C context of the active span, or null when there is none (tracing off). */
    static capture(): TraceCarrier | null;
    /** PRODUCER span `${type} publish`, child of `carrier` when given; `fn` gets the headers to put on the message. */
    static publishSpan<T>(carrier: TraceCarrier | null, type: string, fn: (headers: TraceCarrier) => Promise<T>): Promise<T>;
    /** CONSUMER span `${type} process`, child of the context in `headers` if valid, else a root; `fn` runs inside it. */
    static consumeSpan<T>(headers: Record<string, unknown> | undefined, type: string, fn: () => Promise<T>): Promise<T>;
  }
  ```
  Use `trace.getTracer('event-service-messaging')`, `propagation.inject` and `propagation.extract` (only string header values), and attributes `messaging.system: 'rabbitmq'` and `messaging.message.id`. On throw, record the exception, set status `ERROR`, end the span and rethrow.
- Produces: `PublishableMessage.headers?: Record<string, string>`. `RabbitPublisher` passes it as the AMQP `headers` property.
- Produces in `test/support/tracing.ts`: `installTestTracing(): InMemorySpanExporter`. It registers a `BasicTracerProvider` with a `SimpleSpanProcessor`, an `AsyncLocalStorageContextManager` and a `W3CTraceContextPropagator` globally, and returns the exporter.
- Wiring:
  - `PrismaOutbox.add` stores `traceContext: MessageTracing.capture() ?? Prisma.DbNull` on every row.
  - The relay selects `trace_context` and wraps each `publisher.publish` in `publishSpan(row.trace_context, row.type, headers => publish({ ..., headers }))`.
  - The consumer wraps `process` in `consumeSpan(msg.properties.headers, 'BookingCancelled', ...)`.

- [ ] **Step 1: Write the failing unit tests** (`installTestTracing()` in `beforeAll`)
- `capture returns null when no span is active`
- `capture inside a span returns a traceparent with that trace id`
- `publishSpan continues the carrier's trace and hands its own context to fn`: the publish span's `traceId` equals the carrier's. The headers given to `fn` contain a `traceparent` with the same trace id and the publish span's span id.
- `consumeSpan continues the trace in the headers`: the span's `parentSpanContext.spanId` (or `parentSpanId`, depending on the SDK version) is the header's span id.
- `consumeSpan with a malformed traceparent starts a root span`: `{ traceparent: 'garbage' }` gives a span with no parent, and `fn` still runs.
- `spans record errors`: when `fn` throws, the span status is `ERROR` and the error is rethrown.

- [ ] **Step 2: Write the failing integration tests**
- Relay: `the published message continues the trace of the request that wrote the row`. Inside an active test span, `unitOfWork.run(tx => tx.outbox.add([...]))`, then `relayOnce()`. The message read from RabbitMQ has `properties.headers.traceparent` with the test span's trace id.
- Relay: `relays a row without trace context`. A row is added with no active span, its `trace_context` is NULL, it is published and marked `publishedAt`, and the message carries no `traceparent` header.
- Consumer: `the handler runs inside a span continuing the message's trace`. Publish a valid message with a `traceparent` header. A handler that reads `trace.getActiveSpan()?.spanContext().traceId` sees the header's trace id.

- [ ] **Step 3: Run the tests and confirm they fail**

Run: `npm test -w @group2/event-service -- tracing outbox-relay booking-cancelled-consumer`
Expected: FAIL.

- [ ] **Step 4: Implement**, including the migration and `npm run db:generate -w @group2/event-service`.

- [ ] **Step 5: Run the whole event-service suite**

Run: `npm run test:coverage -w @group2/event-service`
Expected: PASS, with coverage ≥ 70%.

- [ ] **Step 6: Commit**

```bash
git add services/event-service/src/adapters/observability/tracing.ts services/event-service/prisma services/event-service/src/adapters/db/prisma-outbox.ts services/event-service/src/adapters/messaging services/event-service/test/support/tracing.ts services/event-service/test/unit/observability/tracing.test.ts services/event-service/test/integration/messaging services/event-service/package.json package-lock.json
git commit -m "feat(event): carry the trace context through the outbox, the relay and the consumer"
```

### Task 7: Observability stack in Compose (Prometheus, Tempo, Loki, Alloy, Grafana)

**Files:**
- Create: `docker-compose.observability.yml`, `observability/prometheus/prometheus.yml`, `observability/tempo/tempo.yaml`, `observability/alloy/config.alloy`, `observability/grafana/provisioning/datasources/datasources.yml`, `observability/grafana/provisioning/dashboards/dashboards.yml`, `observability/grafana/dashboards/event-service.json`, `observability/README.md`

**Decisions:**
- `docker-compose.observability.yml` is used as `docker compose -f docker-compose.yml -f docker-compose.observability.yml up`. It adds these services:
  - `prometheus` on `9090`, scraping every 5 s.
  - `tempo` with the OTLP HTTP receiver on `4318`, its HTTP API on `3200`, local storage and single binary.
  - `loki` on `3100`, using the image's `/etc/loki/local-config.yaml`.
  - `alloy`, which mounts `/var/run/docker.sock` read-only.
  - `grafana` on `3000`: anonymous Viewer access enabled, admin `admin/admin`, local demo only.

  It also overrides `event-api` (`OTEL_SERVICE_NAME: event-api`) and `event-worker` (`OTEL_SERVICE_NAME: event-worker`), with `OTEL_EXPORTER_OTLP_ENDPOINT: http://tempo:4318` on both. Use named volumes for Prometheus, Tempo, Loki and Grafana data.
- Prometheus jobs: `event-api` → `event-api:3002`, `event-worker` → `event-worker:3002`, path `/metrics`.
- Alloy:
  1. `discovery.docker` finds the containers, and a relabel keeps only Compose services `event-api|event-worker|mocks`.
  2. It sets the label `service` from the Compose service name.
  3. `loki.source.docker` collects the logs.
  4. `loki.process` runs a `stage.json` that extracts `level` and `trace_id`, and a `stage.labels` that adds `level` only. `trace_id` stays in the line, not in a label, to keep cardinality low.
  5. `loki.write` sends to `http://loki:3100/loki/api/v1/push`.
- Grafana datasources (fixed `uid`s):
  - `prometheus`.
  - `loki`, with a derived field `TraceID`: regex `"trace_id":"(\w+)"`, linking to datasource `tempo`.
  - `tempo`, with `tracesToLogsV2` to `loki` and `filterByTraceID: true`.
- Dashboard "Event service", one row per pattern:
  - **HTTP:** request rate by route, p95 latency (`histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))`), 5xx rate.
  - **Resilience:** `circuit_breaker_state` per dependency (state timeline), `rate(dependency_calls_total[1m])` by outcome, `increase(fallbacks_total[5m])`.
  - **Messaging:** `outbox_pending_messages`, `rate(outbox_publish_total[1m])` by outcome, `rate(messages_consumed_total[1m])` by outcome.
  - **Process:** `nodejs_eventloop_lag_seconds`, `process_resident_memory_bytes`.
  - **Logs:** a Loki logs panel `{service=~"event-api|event-worker"}`.

- [ ] **Step 1: Write the files** per the Decisions.
- [ ] **Step 2: Validate the configuration without the event-service images.** They cannot be built on this machine (see Global Constraints).
  - `docker compose -f docker-compose.yml -f docker-compose.observability.yml config --quiet` exits 0.
  - `docker run --rm -v "$PWD/observability/prometheus:/etc/prometheus" --entrypoint promtool <prometheus image> check config /etc/prometheus/prometheus.yml` prints `SUCCESS`.
  - `docker run --rm -v "$PWD/observability/alloy:/etc/alloy" <alloy image> fmt /etc/alloy/config.alloy` exits 0.
  - `docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d prometheus tempo loki grafana`, then:
    - `curl -s localhost:3000/api/datasources` lists uids `prometheus`, `loki` and `tempo`.
    - `curl -s localhost:3000/api/search?query=Event` finds the dashboard.
    - `curl -s localhost:3200/ready` (Tempo) answers `ready`.
    - `curl -s localhost:3100/ready` (Loki) answers `ready`.

    Then run `down`.
- [ ] **Step 3: Write `observability/README.md`.** It covers how to run the stack; the URLs (Grafana 3000, Prometheus 9090); and a 5-minute demo script that the user runs where images build:
  1. Open the dashboard.
  2. Run `curl -X PUT localhost:4000/__mock/faults/places -H 'Content-Type: application/json' -d '{"mode":"fail"}'`, then call an owner read once it exists (until then, use the integration test). Show the breaker go to open and the fallbacks counted.
  3. Open a trace from the Loki logs panel, and from it the logs of the API and the worker.
- [ ] **Step 4: Commit**

```bash
git add docker-compose.observability.yml observability
git commit -m "feat(observability): Prometheus, Tempo, Loki, Alloy and a provisioned Grafana for the event service"
```

### Task 8: ADR 0009, docs and the pattern issues

**Files:**
- Create: `docs/adr/0009-observability-stack.md`
- Modify: `docs/adr/README.md` (index row), `services/event-service/README.md` (an "Observability" section linking `observability/README.md`, and `PlaceCopyRefresh` for owner reads), `README.md` (one line on the observability Compose file)

**ADR 0009** (template `0000-template.md`), "Observability: prom-client + Prometheus, OpenTelemetry traces to Tempo, logs to Loki, one Grafana". Context: the report needs ≥ 2 observability patterns with real implementations. Alternatives:
- ELK/EFK for logs: heavy, a second UI.
- Jaeger for traces: separate UI, no link to the logs.
- OpenTelemetry for metrics too: more moving parts than `prom-client` for the same result.
- node-exporter: measures the host or WSL VM, not the service.
- Logs only to stdout: no aggregation.

Consequences: five more containers, but only in the opt-in Compose file; tracing is off when the endpoint is unset; messaging spans are written by hand because the outbox decouples the publish from the request.

- [ ] **Step 1: Write the ADR, the index row and the README sections.**
- [ ] **Step 2: Prepare the bodies of the pattern issues** (problem, solution, where it lives with links to files, how it is tested and demoed):
  - #17 Health check API
  - #18 Application metrics
  - #19 Timeout + circuit breaker
  - #20 Fallback
  - two new issues: Distributed tracing, and Log aggregation
  - one issue for the outbox + idempotent consumer as messaging patterns

  **Stop and show them to the user before any `gh issue edit` or `gh issue create`.** Issue titles change, and these are outward-facing.
- [ ] **Step 3: Verify:** `npm run format:check` passes.
- [ ] **Step 4: Commit**

```bash
git add docs/adr/0009-observability-stack.md docs/adr/README.md services/event-service/README.md README.md
git commit -m "docs: ADR 0009 observability stack; how to run and demo it"
```
