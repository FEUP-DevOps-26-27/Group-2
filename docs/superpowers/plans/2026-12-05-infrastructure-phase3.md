# Infrastructure Phase 3 (RabbitMQ, outbox relay, consumer, worker) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Event service's worker publishes every outbox message to RabbitMQ, completes events whose end has passed, and handles Group 5's `BookingCancelled` once per message, so the whole asynchronous side of the spec runs in Compose.

**Architecture:** Two commands in `application/commands/` (`complete-event`, `handle-booking-cancelled`) plus a batch use case (`complete-ended-events`) apply the existing domain methods through the `UnitOfWork`. `adapters/messaging/` holds everything that knows RabbitMQ: topology constants, a reconnecting connection, a confirm-channel publisher, the outbox relay (Postgres `FOR UPDATE SKIP LOCKED` + backoff) and the `BookingCancelled` consumer (schema check, dead-letter queue, ack). `main/worker.ts` wires them, runs two non-overlapping interval jobs and serves `/health/*`.

**Tech Stack:** Node 24, TypeScript (NodeNext ESM, `.js` suffixes), `amqplib` (latest major; use its bundled types if it ships them, else `@types/amqplib`), Prisma 7 on PostgreSQL, Zod 4, Vitest 3, Testcontainers (`@testcontainers/postgresql`, `@testcontainers/rabbitmq`).

**Spec:** `docs/2026-12-05-infrastructure-design.md` (§5 "PR 3", §6), on top of `docs/2026-11-28-codebase-organization-design.md` (rows for `BookingCancelled` and the Event Ends job; §9 idempotent consumer). Spec of record: `G2_d1.pdf` §4.2 (messages) and §4.3 (BookingCancelled flow).

## Global Constraints

- Event service and `mocks/` only. Do not touch `services/promoter-service/` and never stage its uncommitted `package.json` change: stage files by path.
- `domain/` imports nothing outside `domain/`; `application/` imports only `domain/`, `application/` and `@group2/contracts`. `amqplib` appears only in `adapters/messaging/` (and the mocks).
- Only environment-specific values are env vars: `BROKER_URL` becomes **required** in `config.ts`. Exchange/queue names, intervals, batch sizes, prefetch and backoff are named constants in `adapters/messaging/topology.ts` or the class that uses them.
- Exchange names come from `EXCHANGES` in `@group2/contracts` (`events`, `places`); routing key = message type (`MESSAGE_TYPES`). Both exchanges are `topic`, durable. We publish on `events`; we consume `BookingCancelled` from `places`.
- The outbox row's `payload` column already holds the full message (header + payload): publish it as-is, JSON, `persistent: true`, `contentType: 'application/json'`, `messageId` and `type` AMQP properties set from the row.
- Header field is `occuredAt` (sic, spec §4.2); do not "fix" it.
- Only ONE worker runs (ADR 0003), but the relay must still be safe with two (design §5 PR 3 test).
- Coverage ≥ 70% per workspace. Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Verify each task from the repo root with `npm run format:check && npm run lint && npm run typecheck` and the task's tests. Database and broker tests need Docker (Testcontainers); they are skipped with `SKIP_DB_TESTS=1`, so run them **without** that flag before committing.

## Review Focus

1. **The broker is down when the worker starts, or restarts while it runs.** Expected: the worker keeps running, health readiness reports the broker down, the relay leaves rows unpublished (attempts recorded), and everything resumes on reconnect with no restart. Test: Task 2 "reconnects after the broker connection drops"; Task 3 "failed publish is retried after backoff".
2. **The same `BookingCancelled` delivered twice** (broker redelivery, or Group 5 re-publishing). Expected: the event changes once and exactly one `EventCancelled` is in the outbox. Test: Task 1 "duplicate message acts once"; Task 4 "duplicate delivery acts once".
3. **A malformed message on our queue** (bad JSON, missing `bookingId`). Expected: dead-lettered without requeue, the consumer keeps consuming. Test: Task 4 "invalid message goes to the DLQ".
4. **The database is briefly unavailable while handling a valid message.** Expected: requeued once, then dead-lettered if it fails again — never an infinite hot loop. Test: Task 4 "handler failure: requeued once, then dead-lettered".
5. **Two relays polling the same outbox.** Expected: each row published once. Test: Task 3 "two relays do not publish the same row twice".

---

### Task 1: Commands `complete-event`, `complete-ended-events` and `handle-booking-cancelled`

**Files:**
- Create: `services/event-service/src/application/commands/complete-event.ts`
- Create: `services/event-service/src/application/commands/complete-ended-events.ts`
- Create: `services/event-service/src/application/commands/handle-booking-cancelled.ts`
- Remove: `services/event-service/src/application/commands/.gitkeep`
- Test: `services/event-service/test/integration/commands/complete-event.test.ts`, `.../handle-booking-cancelled.test.ts` (real Postgres via `describeDb`, `testPrisma`, `truncateAll` from `test/support/db.ts`; event builders in `test/support/events.ts`)

**Interfaces:**
- Consumes: `UnitOfWork`, `EventRepository`, `ApplicationLogger` (`application/ports.ts`); `IntegrationEventMapper.toOutboxMessages(events)`; domain `Event.isDueForCompletion(now)`, `Event.complete(now)`, `Event.handleBookingCancelled(c)`, `BookingCancellation.of({ bookingId, cancelledBy })`, `BookingCancelledOutcome`.
- Produces:
  ```ts
  // complete-event.ts
  export type CompleteEventResult = 'completed' | 'skipped';
  export class CompleteEvent {
    constructor(unitOfWork: UnitOfWork, integrationEvents: IntegrationEventMapper);
    execute(eventId: string, now: Date): Promise<CompleteEventResult>;
  }
  // complete-ended-events.ts  (the Event Ends job's use case)
  export interface CompleteEndedEventsResult { completed: number; failed: number; }
  export class CompleteEndedEvents {
    static readonly BATCH_SIZE = 100;
    constructor(events: EventRepository, completeEvent: CompleteEvent, logger: ApplicationLogger);
    run(now: Date): Promise<CompleteEndedEventsResult>;
  }
  // handle-booking-cancelled.ts
  export interface BookingCancelledInput { messageId: string; bookingId: string; cancelledBy: string; }
  export type HandleBookingCancelledResult = BookingCancelledOutcome | 'duplicate' | 'unknown-booking';
  export class HandleBookingCancelled {
    constructor(unitOfWork: UnitOfWork, integrationEvents: IntegrationEventMapper);
    execute(input: BookingCancelledInput): Promise<HandleBookingCancelledResult>;
  }
  ```
- Rules:
  - `CompleteEvent.execute`: one `unitOfWork.run`. Reload by id; missing, or `!isDueForCompletion(now)` → `'skipped'` (another run or an edit got there first). Otherwise `complete(now)`, `events.update`, `outbox.add(mapper.toOutboxMessages(event.pullDomainEvents()))` → `'completed'`.
  - `CompleteEndedEvents.run`: `events.findEndedPublished(now, BATCH_SIZE)`, then `completeEvent.execute(e.eventId, now)` **one transaction per event**; a throw is logged with `logger.error({ eventId, err }, ...)` and counted in `failed`, and the loop continues. `'completed'` counts in `completed`.
  - `HandleBookingCancelled.execute`: one `unitOfWork.run`. First `processedMessages.markProcessed(messageId)`; `false` → `'duplicate'` (nothing else). Then `events.findByReservationId(bookingId)`; `null` → `'unknown-booking'` (the processed row stays, so a redelivery is a duplicate). Otherwise `outcome = event.handleBookingCancelled(BookingCancellation.of(...))`; when not `'ignored'`, `update` + outbox add. Return `outcome`.

- [ ] **Step 1: Write the failing tests** (integration, `describeDb`)

complete-event:
- `completes a PUBLISHED event that has ended and writes EventCompleted` — result `'completed'`; reloaded status `COMPLETED`; exactly one outbox row with `type === 'EventCompleted'`.
- `skips an event that has not ended` → `'skipped'`, status unchanged, no outbox row.
- `skips a missing event` → `'skipped'`.
- `CompleteEndedEvents completes only the due events and counts them` — two ended PUBLISHED events, one future PUBLISHED, one ended DRAFT → `{ completed: 2, failed: 0 }`.
- `CompleteEndedEvents keeps going when one event fails` — wrap `CompleteEvent` in a fake whose first call throws → `{ completed: 1, failed: 1 }` with two due events, and the logger's `error` was called.

handle-booking-cancelled:
- `PUBLISHED event is cancelled with VENUE_CANCELLED` → `'cancelled'`; status `CANCELLED`; one outbox row `EventCancelled` whose payload `reason === 'VENUE_CANCELLED'`.
- `DRAFT event loses its place` → `'place-released'`; reloaded `booking === null`; no outbox row.
- `cancelledBy events is ignored` → `'ignored'`, event unchanged.
- `unknown booking id` → `'unknown-booking'`.
- `duplicate message acts once` — same `messageId` twice → first `'cancelled'`, second `'duplicate'`; still exactly one `EventCancelled` outbox row.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/integration/commands`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement the three classes**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/integration/commands`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/application/commands services/event-service/test
git commit -m "feat(event): complete-event, complete-ended-events and handle-booking-cancelled commands"
```

---

### Task 2: RabbitMQ topology, reconnecting connection and confirm publisher

**Files:**
- Create: `services/event-service/src/adapters/messaging/topology.ts`
- Create: `services/event-service/src/adapters/messaging/rabbit-connection.ts`
- Create: `services/event-service/src/adapters/messaging/rabbit-publisher.ts`
- Modify: `services/event-service/package.json` (`amqplib`; dev `@testcontainers/rabbitmq`, `@types/amqplib` only if needed) and `package-lock.json` (install from root)
- Modify: `services/event-service/test/support/postgres.ts` → also start RabbitMQ (`rabbitmq:4-alpine`) unless `SKIP_DB_TESTS=1` or `TEST_BROKER_URL` is set; `provide('brokerUrl', ...)`. Rename nothing else.
- Create: `services/event-service/test/support/broker.ts` (`describeBroker = describe.skipIf(!inject('brokerUrl'))`)
- Test: `services/event-service/test/integration/messaging/rabbit.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // topology.ts
  export const TOPOLOGY = {
    publishExchange: EXCHANGES.events,              // 'events', topic, durable
    placesExchange: EXCHANGES.places,               // 'places', topic, durable
    bookingCancelledQueue: 'event-service.booking-cancelled',   // durable, bound to places/BookingCancelled
    deadLetterExchange: 'event-service.dlx',        // fanout, durable
    bookingCancelledDlq: 'event-service.booking-cancelled.dlq', // durable, bound to the DLX
  } as const;
  export class Topology { static assert(channel: Channel | ConfirmChannel): Promise<void>; }  // asserts all of the above; the main queue gets `deadLetterExchange` as x-dead-letter-exchange
  // rabbit-connection.ts
  export class BrokerUnavailableError extends Error {}
  export class RabbitConnection {
    static readonly INITIAL_RETRY_MS = 1_000;
    static readonly MAX_RETRY_MS = 30_000;
    constructor(url: string, logger: Logger, retry?: { initialMs: number; maxMs: number });
    start(): void;                                     // connects in the background; retries with doubling backoff, forever, until close()
    onConnected(handler: (channels: { publish: ConfirmChannel; consume: Channel }) => Promise<void>): void; // run on every (re)connection, after Topology.assert
    publishChannel(): ConfirmChannel;                  // throws BrokerUnavailableError when not connected
    isConnected(): boolean;
    readinessCheck(): ReadinessCheck;                  // { name: 'broker', check } — throws when not connected
    close(): Promise<void>;                            // stops retrying, closes the connection
  }
  // rabbit-publisher.ts
  export interface PublishableMessage { messageId: string; type: string; routingKey: string; body: unknown; }
  export interface MessagePublisher { publish(message: PublishableMessage): Promise<void>; }
  export class RabbitPublisher implements MessagePublisher {
    constructor(connection: RabbitConnection);
    publish(message: PublishableMessage): Promise<void>; // resolves after the broker confirms; rejects on nack, channel error or BrokerUnavailableError
  }
  ```
- Behaviour: a connection or channel `close`/`error` that was not caused by `close()` logs `warn` and schedules a reconnect; `isConnected()` is false meanwhile. Each reconnection creates fresh channels, re-asserts the topology and re-runs every `onConnected` handler. Retry delay doubles from `initialMs` up to `maxMs` and resets after a successful connect.

- [ ] **Step 1: Write the failing tests** (`describeBroker`; tests use `retry: { initialMs: 50, maxMs: 200 }`)

- `asserts the topology` — after `start()` and waiting for `isConnected()`, a separate amqplib connection's `checkExchange('events')`, `checkExchange('places')`, `checkQueue('event-service.booking-cancelled')` and `checkQueue('event-service.booking-cancelled.dlq')` all resolve.
- `publishes with confirms to the events exchange` — a test queue bound to `events` with `#`; `publish({ messageId: 'm1', type: 'EventPublished', routingKey: 'EventPublished', body: { a: 1 } })`; the test consumer receives JSON `{ a: 1 }` with `properties.messageId === 'm1'`, `properties.type === 'EventPublished'`, `fields.routingKey === 'EventPublished'`, `properties.deliveryMode === 2`.
- `publish fails fast when not connected` — a `RabbitConnection` to `amqp://127.0.0.1:1` (never connects): `publish` rejects with `BrokerUnavailableError`; `readinessCheck().check()` rejects.
- `reconnects after the broker connection drops` — `RabbitConnection` exposes `/** @internal test hook */ dropForTest(): Promise<void>`, which closes the current connection as if the network failed (it must NOT set the "closed by close()" flag). Call it; wait until `isConnected()` is true again; the `onConnected` handler ran twice; a publish after the reconnect succeeds.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/integration/messaging/rabbit.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement topology, connection and publisher**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/integration/messaging`
Expected: PASS; the whole event-service suite still passes.

- [ ] **Step 5: Commit**

```bash
git add package-lock.json services/event-service/package.json services/event-service/src/adapters/messaging services/event-service/test
git commit -m "feat(event): RabbitMQ topology, reconnecting connection and confirm publisher"
```

---

### Task 3: Outbox relay with backoff, and the interval job runner

**Files:**
- Modify: `services/event-service/prisma/schema.prisma` (`OutboxMessage.nextAttemptAt DateTime? @map("next_attempt_at") @db.Timestamptz(3)`); create the migration with `npx prisma migrate dev --name outbox_next_attempt --create-only` against a scratch database (or hand-write the SQL file in a new `prisma/migrations/<timestamp>_outbox_next_attempt/migration.sql` with `ALTER TABLE "outbox" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(3);` and a partial index `CREATE INDEX "outbox_pending_idx" ON "outbox" ("occurred_at") WHERE "published_at" IS NULL;`)
- Create: `services/event-service/src/adapters/messaging/outbox-relay.ts`
- Create: `services/event-service/src/adapters/scheduling/interval-job.ts`
- Test: `services/event-service/test/integration/messaging/outbox-relay.test.ts`, `services/event-service/test/unit/scheduling/interval-job.test.ts`

**Interfaces:**
- Consumes: `MessagePublisher`, `PublishableMessage` (Task 2); `PrismaClient`.
- Produces:
  ```ts
  export interface RelayResult { published: number; failed: number; }
  export class OutboxRelay {
    static readonly BATCH_SIZE = 50;
    static readonly BASE_BACKOFF_MS = 1_000;
    static readonly MAX_BACKOFF_MS = 60_000;
    static readonly TRANSACTION_TIMEOUT_MS = 30_000;
    constructor(prisma: PrismaClient, publisher: MessagePublisher, logger: Logger, clock?: () => Date);
    relayOnce(): Promise<RelayResult>;
  }
  export class IntervalJob {
    constructor(name: string, intervalMs: number, task: () => Promise<unknown>, logger: Logger);
    start(): void;            // runs task, waits intervalMs AFTER it settles, repeats (never overlaps)
    stop(): Promise<void>;    // no new runs; resolves when a running task settles
  }
  ```
- Relay algorithm (one interactive `$transaction` with `timeout: TRANSACTION_TIMEOUT_MS`):
  1. `SELECT id, type, routing_key, payload, attempts FROM outbox WHERE published_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= $now) ORDER BY occurred_at LIMIT $BATCH_SIZE FOR UPDATE SKIP LOCKED` (`$queryRaw`).
  2. For each row in order: `publisher.publish({ messageId: id, type, routingKey: routing_key, body: payload })`. Success → `published_at = now`. Failure → `attempts + 1`, `last_error` (message, max 1 000 chars), `next_attempt_at = now + min(BASE_BACKOFF_MS · 2^attempts, MAX_BACKOFF_MS)` (with `attempts` the value before the increment), `logger.warn`.
  3. Return counts. A failure on one row does not stop the batch.
- `IntervalJob`: a throw from `task` is logged at `error` with `{ job: name, err }` and the schedule continues.

- [ ] **Step 1: Write the failing tests**

outbox-relay (`describeDb`; a fake `MessagePublisher` that records calls and can fail by `messageId`; one test with the real `RabbitPublisher` under `describeBroker`):
- `publishes pending rows in occurred_at order and marks them published` — 3 rows → `{ published: 3, failed: 0 }`; publisher saw them oldest first; all rows have `publishedAt` set.
- `skips rows already published`.
- `failed publish is retried after backoff` — clock fixed at T; publisher fails `m2` → `{ published: 2, failed: 1 }`; `m2` has `attempts 1`, `lastError` set, `nextAttemptAt = T + 1 000 ms`; a second `relayOnce()` at T does not try `m2`; at T + 1 000 ms it does, and succeeds.
- `backoff is capped at MAX_BACKOFF_MS` — row with `attempts 10` fails → `nextAttemptAt = T + 60 000 ms`.
- `two relays do not publish the same row twice` — 20 rows; a publisher that waits 20 ms per message, shared by two `OutboxRelay` instances on two Prisma clients, `Promise.all([a.relayOnce(), b.relayOnce()])` → total published 20, publisher saw 20 distinct ids.
- `end to end with RabbitMQ` (`describeBroker` too) — one row whose payload is a valid `EventPublished` message; after `relayOnce()` a test queue bound to `events`/`EventPublished` receives it, and it parses with `eventPublishedMessageSchema` from `@group2/contracts`.

interval-job (unit, fake timers not needed: use `intervalMs` 10):
- `runs repeatedly and never overlaps` — a task that takes 30 ms and counts concurrent runs: after ~120 ms, max concurrency 1 and runs ≥ 2.
- `keeps running after the task throws` — logger `error` called; later runs still happen.
- `stop waits for the running task` — `await stop()` resolves after the in-flight task finished; no run starts afterwards.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/integration/messaging/outbox-relay.test.ts test/unit/scheduling`
Expected: FAIL.

- [ ] **Step 3: Implement the migration, `OutboxRelay` and `IntervalJob`** (run `npm run db:generate -w @group2/event-service` after the schema change)

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service`
Expected: PASS (the globalSetup applies the new migration).

- [ ] **Step 5: Commit**

```bash
git add services/event-service/prisma services/event-service/src/adapters services/event-service/test
git commit -m "feat(event): outbox relay with SKIP LOCKED and backoff; interval job runner"
```

---

### Task 4: `BookingCancelled` consumer

**Files:**
- Create: `services/event-service/src/adapters/messaging/booking-cancelled-consumer.ts`
- Test: `services/event-service/test/integration/messaging/booking-cancelled-consumer.test.ts`

**Interfaces:**
- Consumes: `RabbitConnection.onConnected`, `TOPOLOGY` (Task 2); `HandleBookingCancelled`, `BookingCancelledInput` (Task 1); `bookingCancelledMessageSchema` from `@group2/contracts`.
- Produces:
  ```ts
  export interface BookingCancelledHandler { execute(input: BookingCancelledInput): Promise<unknown>; }  // HandleBookingCancelled satisfies it
  export class BookingCancelledConsumer {
    static readonly PREFETCH = 10;
    constructor(connection: RabbitConnection, handler: BookingCancelledHandler, logger: Logger);
    register(): void;  // registers an onConnected handler that sets prefetch and consumes TOPOLOGY.bookingCancelledQueue
  }
  ```
- Per delivery:
  1. Parse the body as JSON and validate with `bookingCancelledMessageSchema`. Invalid → `logger.warn` (with the Zod issues, not the whole body) and `nack(msg, false, false)` (dead-lettered).
  2. Valid → `handler.execute({ messageId: header.messageId, bookingId, cancelledBy })`, then `ack`. Log the result at `info` with `{ messageId, bookingId, result }`.
  3. Handler throws → `logger.error`; if `msg.fields.redelivered` is false → `nack(msg, false, true)` (requeue once); otherwise `nack(msg, false, false)` (dead-letter).

- [ ] **Step 1: Write the failing tests** (`describeBroker` + `describeDb` for the real-command cases; each test purges both queues first)

Publish test messages to exchange `places` with routing key `BookingCancelled` from a separate test channel. A helper `waitFor(predicate, timeoutMs = 5_000)` polls every 25 ms.
- `valid message runs the handler and is acked` — fake handler records inputs; after delivery it saw `{ messageId, bookingId, cancelledBy }`; `checkQueue` of both queues reports 0 messages.
- `invalid message goes to the DLQ` — body `{ "type": "BookingCancelled" }` and a non-JSON body `not json` → handler never called; DLQ holds 2 messages.
- `handler failure: requeued once, then dead-lettered` — handler always throws → called exactly twice for one message; DLQ holds 1.
- `duplicate delivery acts once` — real `HandleBookingCancelled` + `PrismaUnitOfWork`; a PUBLISHED event with reservation `b1` in the DB; publish the same valid message (same `messageId`, `bookingId: 'b1'`, `cancelledBy: 'places'`) twice → event `CANCELLED`, exactly one `EventCancelled` outbox row, `processed_message` has one row.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/integration/messaging/booking-cancelled-consumer.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the consumer**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/integration/messaging`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/messaging services/event-service/test
git commit -m "feat(event): idempotent BookingCancelled consumer with dead-letter queue"
```

---

### Task 5: Mocks publish `BookingCancelled` (dev-only demo endpoint)

**Files:**
- Modify: `mocks/src/places.ts`, `mocks/src/app.ts`, `mocks/src/main.ts`, `mocks/package.json` (`amqplib`; dev `@group2/contracts` `"*"` for the schema test), `mocks/README.md`
- Create: `mocks/src/booking-cancelled-publisher.ts`
- Test: `mocks/test/places.test.ts` (new cases)

**Interfaces:**
- Produces:
  ```ts
  export interface CancellationPublisher { publish(message: object): Promise<void>; }
  export class AmqpCancellationPublisher implements CancellationPublisher {
    constructor(brokerUrl: string);   // connects lazily on first publish; exchange 'places' (topic, durable), routing key 'BookingCancelled', persistent, JSON
    publish(message: object): Promise<void>;
    close(): Promise<void>;
  }
  // app.ts
  export function createMockApp(options?: { cancellations?: CancellationPublisher }): Express;
  ```
- `main.ts`: when `BROKER_URL` is set, pass `new AmqpCancellationPublisher(process.env.BROKER_URL)`; otherwise none.
- Route `POST /places/__mock/bookings/:bookingId/cancel`, body optional `{ promoterId?: string; reason?: string }`:
  - unknown booking → 404 problem;
  - no publisher configured → 503 problem `broker-not-configured` (booking NOT removed);
  - otherwise remove the booking and publish `{ messageId: randomUUID(), type: 'BookingCancelled', occuredAt: new Date().toISOString(), schemaVersion: 1, payload: { bookingId, eventId, promoterId: promoterId ?? '00000000-0000-4000-8000-000000000000', venueId, cancelledBy: 'places', reason: reason ?? 'VENUE_MANAGER_CANCELLED' } }` → 202 with the message.

- [ ] **Step 1: Write the failing tests** (fake `CancellationPublisher` recording messages)

- `cancel publishes a valid BookingCancelled and removes the booking` — 202; recorded message parses with `bookingCancelledMessageSchema` from `@group2/contracts`; `GET /places/bookings?eventId=` returns `[]`.
- `cancel of an unknown booking is 404`, nothing published.
- `cancel without a broker is 503 and keeps the booking`.

- [ ] **Step 2: Run to see them fail**

Run: `npm install && npm test -w @group2/mocks`
Expected: FAIL.

- [ ] **Step 3: Implement the route and the publisher**

`AmqpCancellationPublisher` needs a broker, so it has no unit test: add `src/booking-cancelled-publisher.ts` to the mocks coverage `exclude`, with a comment that it is exercised in Compose.

- [ ] **Step 4: Run the checks**

Run: `npm run test:coverage -w @group2/mocks`
Expected: PASS, coverage ≥ 70%.

- [ ] **Step 5: Commit**

```bash
git add package-lock.json mocks
git commit -m "feat(mocks): publish BookingCancelled on demand for the end-to-end demo"
```

---

### Task 6: Worker wiring, configuration, Compose and docs

**Files:**
- Modify: `services/event-service/src/main/worker.ts`, `services/event-service/src/config.ts`, `services/event-service/test/unit/config.test.ts`
- Modify: `docker-compose.yml`, `.env.example`
- Modify: `services/event-service/README.md` (section "The worker"), `mocks/README.md` (end-to-end `BookingCancelled` demo with curl)
- Create: `docs/adr/0008-idempotent-consumer-and-dead-letter-queue.md`; modify `docs/adr/README.md`; update `docs/adr/0005-transactional-outbox-with-unit-of-work.md` "Consequences" with one line pointing to the relay (`adapters/messaging/outbox-relay.ts`)

**Interfaces:**
- Consumes: everything above.
- `worker.ts` builds: Prisma client; `RabbitConnection(config.BROKER_URL, logger)`; `RabbitPublisher`; `OutboxRelay`; `IntervalJob('outbox-relay', RELAY_INTERVAL_MS = 1_000, () => relay.relayOnce(), logger)`; `CompleteEvent` + `CompleteEndedEvents` + `IntervalJob('event-ends', EVENT_ENDS_INTERVAL_MS = 60_000, () => completeEnded.run(new Date()), logger)`; `HandleBookingCancelled` + `BookingCancelledConsumer.register()`; then `connection.start()`, both jobs `start()`. An HTTP server from `createApp({ logger, readinessChecks: [databaseReadinessCheck(prisma), connection.readinessCheck()] })` on `config.PORT`. Shutdown on SIGTERM/SIGINT: stop jobs, close the server, `connection.close()`, `prisma.$disconnect()`, with the same 10 s forced-exit timer as `api.ts`. The two interval constants live at the top of `worker.ts`.
- `config.ts`: `BROKER_URL: z.string().min(1)` required (remove the "optional for now" comment).
- Compose: `broker` gets a healthcheck (`rabbitmq-diagnostics -q ping`, interval 10s, retries 10); `event-worker` gets `depends_on` `event-migrate: service_completed_successfully` and `broker: service_healthy` (replacing `event-api`), its own healthcheck on `/health/ready` port 3002 like `event-api`'s; `mocks` gets `BROKER_URL: ${BROKER_URL:-amqp://guest:guest@broker:5672}` and `depends_on: broker: service_healthy`.
- ADR 0008 (template `docs/adr/0000-template.md`): context = at-least-once delivery (spec §4.2), Group 5 may redeliver; decision = `processed_message` written in the same transaction as the state change, invalid messages dead-lettered without requeue, handler failures requeued once then dead-lettered; alternatives = natural idempotency only (rejected: `EventCancelled` would be emitted twice for a redelivered message racing a state read), broker-side dedup (not offered by RabbitMQ), infinite requeue (hot loop); consequences = the DLQ must be inspected by hand; `processed_message` grows (no cleanup yet — note it).

- [ ] **Step 1: Write the failing test**

`config.test.ts`: missing `BROKER_URL` → throws mentioning `BROKER_URL`.

- [ ] **Step 2: Run to see it fail**

Run: `SKIP_DB_TESTS=1 npm test -w @group2/event-service -- test/unit/config.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement worker, config, Compose, `.env.example`, READMEs and ADRs**

- [ ] **Step 4: Run the full verification**

Run: `npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test:coverage` and `docker compose config -q`
Expected: all PASS; coverage ≥ 70% everywhere.

- [ ] **Step 5: Commit**

```bash
git add services/event-service mocks/README.md docker-compose.yml .env.example docs/adr
git commit -m "feat(event): worker runs the outbox relay, Event Ends job and BookingCancelled consumer; ADR 0008"
```
