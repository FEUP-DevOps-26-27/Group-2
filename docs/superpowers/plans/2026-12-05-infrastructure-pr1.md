# Infrastructure PR 1 (persistence and inbound HTTP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After this PR, an endpoint author only writes a command or query file, a route and tests. Persistence, authentication, validation, error mapping and wiring already exist in both services.

**Architecture:** Hexagonal, as in the 11-28 design. `application/ports.ts` declares interfaces. `adapters/db` implements them with Prisma 7 on PostgreSQL, with optimistic concurrency on `version`, and on the Event side a `UnitOfWork` that runs the event write and the outbox write in one interactive `$transaction`. `adapters/http` adds the caller rules, Zod validation and the mapping from domain errors to problem+json. `main/api.ts` is the composition root.

**Tech Stack:** Node 24, TypeScript (NodeNext ESM, `.js` import suffixes), Express 5, Zod 4, Prisma 7.10.1 + `@prisma/adapter-pg`, pino, Vitest 3, supertest, `@testcontainers/postgresql`.

**Spec:** `docs/2026-12-05-infrastructure-design.md` (§5 "PR 1", §6, §9), on top of `docs/2026-11-28-codebase-organization-design.md`.

## Global Constraints

- Only environment-specific values are env vars (`DATABASE_URL`, `PORT`, `NODE_ENV`, `LOG_LEVEL`). Tuning values and service names are named constants. Each env var is listed in `.env.example` and in `docker-compose.yml`.
- `config.ts` validates with Zod and throws at startup. `DATABASE_URL` becomes **required** in both services.
- `domain/` imports nothing outside `domain/`. `application/` imports only `domain/` and `@group2/contracts`. Prisma, Express and pino appear only in `adapters/` and `main/`.
- Object-oriented style: classes, no loose exported helper functions in `domain/` and `application/`. Express middleware factories in `adapters/http` may be functions, following the existing `requestId` and `errorHandler`.
- Message header field `occurredAt` (not the spec's `occuredAt`). The exchange we publish to is `events`, and the routing key is the message type. `BookingCancelled` comes from exchange `places`.
- Allowed service names are constants: `tickets` (Group 3, may read a tax ID) and `reviews` (Group 1, `getReviewEligibility`). Our own name, sent to Group 5, is `events`.
- Problem `type` for a domain error is `urn:group2:problem:<code>`.
- Coverage must stay ≥ 70% per workspace (`vitest.shared.ts`). The generated Prisma client is excluded from coverage, lint and Prettier.
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Concurrent saves of the same aggregate.** Two requests load version 3 and both save. Expected: one succeeds (version 4), the other gets `ConcurrencyConflictError` → 409, never a silent overwrite. Test: Task 3 Step 1 and Task 8 Step 1, "stale version".
2. **A transaction that fails after the outbox write.** Expected: neither the event row nor the outbox rows remain. Test: Task 8 Step 1, "rolls back event and outbox together".
3. **Inserting a tax ID or a promoter id that already exists, in a race** (passes the domain's lookup, fails at the unique index). Expected: 409 `tax-id-already-registered` or `already-promoter`, not 500. Test: Task 3 Step 1, "unique violation maps to domain error".
4. **Header present but blank** (`X-User-Id: "   "`). Expected: 401, the same as a missing header. Test: Task 4 Step 1.
5. **Query string with repeated keys or wrong types** (`?page=abc&page=2`). Expected: 400 with `errors[].path`, not 500 or a silent coercion of the wrong value. Test: Task 4 Step 1, "rejects bad query".

---

## File Structure

```
packages/contracts/src/
  messaging.ts                  exchange names, routing keys, service names (constants)
  messages/event-published.ts   … one file per message (6 files) + index re-exports
services/promoter-service/
  prisma.config.ts
  prisma/schema.prisma, prisma/migrations/<ts>_init/migration.sql
  src/generated/prisma/         (git-ignored, from `prisma generate`)
  src/application/ports.ts      PromoterRepository, ConcurrencyConflictError
  src/adapters/db/prisma-client.ts, prisma-promoter-repository.ts
  src/adapters/http/auth.ts, validate.ts, problem.ts (extended)
  src/main/api.ts               composition root
  test/support/postgres.ts      Vitest globalSetup (Testcontainers)
  test/support/db.ts            helpers: client for tests, truncate
services/event-service/
  (same shape) + src/application/integration-events.ts
  src/adapters/db/prisma-event-repository.ts, prisma-outbox.ts,
                  prisma-processed-messages.ts, prisma-unit-of-work.ts
docs/adr/README.md, 0000-template.md, 0001…0006-*.md
```

---

### Task 1: Ports for both services (push first so the team can code against them)

**Files:**
- Create: `services/promoter-service/src/application/ports.ts`
- Create: `services/event-service/src/application/ports.ts`
- Create: `services/event-service/src/application/errors.ts` and `services/promoter-service/src/application/errors.ts`
- Test: `services/*/test/unit/application/errors.test.ts`

**Interfaces (Produces):**

Promoter (`ports.ts`):
```ts
export interface PromoterRepository {
  findById(promoterId: string): Promise<Promoter | null>;
  findByTaxId(taxId: string): Promise<Promoter | null>;
  /** Inserts with version 0. Throws AlreadyPromoterError / TaxIdAlreadyRegisteredError on unique violation. */
  add(promoter: Promoter): Promise<void>;
  /** Saves only if the stored version equals promoter.version, then stores version + 1. Otherwise throws ConcurrencyConflictError. */
  update(promoter: Promoter): Promise<void>;
}
```

Event (`ports.ts`):
```ts
export interface Page { page: number; limit: number }          // page is 1-based
export interface PageResult<T> { items: T[]; total: number; page: number; limit: number }
export interface EventSearchFilters { category?: EventCategoryValue; city?: string; from?: Date; to?: Date }
// findEvents (spec §4.1): only PUBLISHED events; `from`/`to` bound startDateTime; ordered by startDateTime asc.

export interface EventRepository {
  findById(eventId: string): Promise<Event | null>;
  add(event: Event): Promise<void>;
  update(event: Event): Promise<void>;                         // same version rule as Promoter
  search(filters: EventSearchFilters, page: Page): Promise<PageResult<Event>>;
  listByPromoter(promoterId: string, status: EventStatus | undefined, page: Page): Promise<PageResult<Event>>;
  findByReservationId(reservationId: string): Promise<Event | null>;
  findEndedPublished(now: Date, limit: number): Promise<Event[]>; // PUBLISHED and endDateTime <= now
  hasCompletedEventAt(promoterId: string, placeId: string): Promise<boolean>;
}

export interface OutboxMessage { messageId: string; type: string; routingKey: string; payload: unknown; occurredAt: Date }
export interface Outbox { add(messages: OutboxMessage[]): Promise<void> }

export interface ProcessedMessages {
  /** Records messageId; returns false if it was already recorded (duplicate delivery). */
  markProcessed(messageId: string): Promise<boolean>;
}

export interface TransactionContext { events: EventRepository; outbox: Outbox; processedMessages: ProcessedMessages }
export interface UnitOfWork { run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> }
```

`errors.ts` (both services): `export class ConcurrencyConflictError extends Error` with `readonly code = 'concurrency-conflict'`, the constructor `(aggregate: string, id: string)`, and the message `"<aggregate> <id> was changed by another request; reload and retry"`.

- [ ] **Step 1: Write the failing test** `errors.test.ts`. It asserts that `new ConcurrencyConflictError('Event', 'e1')` is an `Error`, has `code === 'concurrency-conflict'`, and that its message contains `Event e1`.
- [ ] **Step 2: Run** `npm test -w @group2/event-service -- errors` and `npm test -w @group2/promoter-service -- errors`. Expected: FAIL (module not found).
- [ ] **Step 3: Write the two `errors.ts` files and the two `ports.ts` files** exactly as above. Domain types are imported with `import type` from `../domain/…`.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: declare application ports and concurrency error`. Then **ask the user** whether to push the branch and open a draft PR now, so the team can see `ports.ts`. Pushing is visible to others, so do not push without asking.

---

### Task 2: Promoter persistence setup (Prisma 7, migration, Testcontainers, Compose)

**Files:**
- Modify: `services/promoter-service/package.json` (deps + scripts), `package-lock.json` (already has `@prisma/client` and `prisma`; this task commits them)
- Create: `services/promoter-service/prisma.config.ts`, `prisma/schema.prisma`, `prisma/migrations/*_init/migration.sql`
- Create: `services/promoter-service/src/adapters/db/prisma-client.ts`
- Create: `services/promoter-service/test/support/postgres.ts`, `test/support/db.ts`
- Modify: `services/promoter-service/vitest.config.ts`, `src/config.ts`, `.gitignore`, `eslint.config.mjs`, `.prettierignore`, `vitest.shared.ts` (coverage exclude `src/generated/**`)
- Modify: `services/promoter-service/Dockerfile`, `docker-compose.yml`, `.env.example`
- Test: `services/promoter-service/test/integration/db/connection.test.ts`, `test/unit/config.test.ts`

**Interfaces (Produces):**
- `createPrismaClient(databaseUrl: string): PrismaClient` in `prisma-client.ts`. It uses `new PrismaPg({ connectionString })`. `PrismaClient` is imported from `../../generated/prisma/client.js`.
- `databaseReadinessCheck(prisma: PrismaClient): ReadinessCheck` with name `'database'`, running ``prisma.$queryRaw`SELECT 1` ``. It lives in the same file.
- Test helpers in `test/support/db.ts`: `testPrisma(): PrismaClient` (from `inject('databaseUrl')`), and `truncateAll(prisma): Promise<void>`. `describeDb` is `describe.skipIf(!inject('databaseUrl'))`.

**Decisions:**
- Schema: `generator client { provider = "prisma-client"; output = "../src/generated/prisma"; moduleFormat = "esm" }` and `datasource db { provider = "postgresql" }`. The URL comes from `prisma.config.ts` (`defineConfig({ schema, migrations: { path }, datasource: { url: env('DATABASE_URL') } })`).
- Model `Promoter` `@@map("promoter")`: `promoterId String @id @map("promoter_id")`, `taxId String @unique @map("tax_id")`, `contactEmail String @map("contact_email")`, `version Int @default(0)`, `createdAt DateTime @default(now()) @db.Timestamptz @map("created_at")`, `updatedAt DateTime @updatedAt @db.Timestamptz @map("updated_at")`.
- Scripts: `"db:generate": "prisma generate"`, `"db:migrate": "prisma migrate dev"`, `"db:deploy": "prisma migrate deploy"`, `"postinstall": "prisma generate"`. `"build"` becomes `"prisma generate && tsc -p tsconfig.json"`. `typecheck` and `test` also run `prisma generate` first (`pretypecheck`, `pretest`), so CI works with a fresh checkout.
- `prisma generate` needs `DATABASE_URL` set only if `prisma.config.ts` reads it eagerly. Use `env('DATABASE_URL')` only inside `datasource`, and check that `prisma generate` runs with no `DATABASE_URL` (CI has none at that step). If it fails, give the config a placeholder fallback for generate only.
- Testcontainers global setup (`test/support/postgres.ts`, `vitest.config.ts` → `globalSetup`):
  - If `SKIP_DB_TESTS=1`, provide `databaseUrl = ''`.
  - Otherwise, if `TEST_DATABASE_URL` is set, use it.
  - Otherwise start `new PostgreSqlContainer('postgres:17-alpine')`.
  - Then run `npx prisma migrate deploy` with `DATABASE_URL` set to that URL, `project.provide('databaseUrl', url)`, and stop the container in teardown. Declare `ProvidedContext` in `test/support/vitest.d.ts`. Set `testTimeout`/`hookTimeout` to 60 s in this workspace's config only.
- Dockerfile: the build stage runs `npx prisma generate` before `tsc`. Add a stage `migrate` (`FROM build AS migrate`, `WORKDIR /app/services/promoter-service`, `CMD ["npx","prisma","migrate","deploy"]`). The runtime stage copies `dist` (which now includes the generated client compiled from `src/generated`).
- Compose: new service `promoter-migrate` (same build, `target: migrate`, `DATABASE_URL` as the API, `depends_on: promoter-db: service_healthy`). `promoter-api` `depends_on` it with `condition: service_completed_successfully`.

- [ ] **Step 1: Write the failing tests.**
  - `config.test.ts`: add "requires DATABASE_URL". `loadConfig({})` throws with a message containing `DATABASE_URL`. Update the existing config tests to pass a `DATABASE_URL`.
  - `connection.test.ts` (`describeDb`): `await databaseReadinessCheck(testPrisma()).check()` resolves, and a `promoter` row can be inserted and read back with `version` 0.
- [ ] **Step 2: Run** `npm test -w @group2/promoter-service`. Expected: FAIL (missing modules or config not requiring the URL).
- [ ] **Step 3: Install and write the setup.** Run `npm i -w @group2/promoter-service @prisma/adapter-pg@~7.10.1` and `npm i -D -w @group2/promoter-service @testcontainers/postgresql`. Write the schema and config, run `npm run db:migrate -w @group2/promoter-service -- --name init` against a throwaway Postgres (`docker run --rm -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:17-alpine`), and commit the generated `migration.sql`. Add `src/generated/` to `.gitignore`, the ESLint ignores and `.prettierignore`.
- [ ] **Step 4: Run** `npm test -w @group2/promoter-service`, then `npm run typecheck`, `npm run lint`, `npm run format:check`. Expected: all PASS. With Docker stopped and `SKIP_DB_TESTS=1`, the unit tests still pass.
- [ ] **Step 5: Verify Compose.** Run `docker compose up --build promoter-api`. Expected: `promoter-migrate` exits 0, `promoter-api` becomes healthy, and `curl localhost:3001/health/ready` returns 200 once Task 5 wires the check. Until then, check that the `promoter` table exists via `docker compose exec promoter-db psql -U postgres -d promoter -c '\d promoter'`.
- [ ] **Step 6: Commit** `feat(promoter): add Prisma schema, initial migration and test database`.

---

### Task 3: PrismaPromoterRepository

**Files:**
- Create: `services/promoter-service/src/adapters/db/prisma-promoter-repository.ts`
- Test: `services/promoter-service/test/integration/db/prisma-promoter-repository.test.ts`

**Interfaces:**
- Consumes: `PromoterRepository`, `ConcurrencyConflictError` (Task 1); `createPrismaClient`, test helpers (Task 2); `Promoter.fromSnapshot/toSnapshot` (domain).
- Produces: `class PrismaPromoterRepository implements PromoterRepository`, with `constructor(prisma: PrismaClient)`.

**Decisions:** `update` does `updateMany({ where: { promoterId, version }, data: { ...snapshot, version: { increment: 1 } } })`. A `count` of 0 throws `ConcurrencyConflictError('Promoter', id)`. `add` catches Prisma `P2002`: if the violated field is `tax_id`, it throws `TaxIdAlreadyRegisteredError`; on the primary key it throws `AlreadyPromoterError`.

- [ ] **Step 1: Write the failing tests** (`describeDb`, `truncateAll` in `beforeEach`):
  - "round-trips a promoter": `add(Promoter.register(...))`, then `findById` returns the same `toSnapshot()` with version 0.
  - "findByTaxId finds the holder; null when none".
  - "update increments version": load, `updateProfile`, `update`, then reload gives version 1 and the new email.
  - "stale version": load the same promoter twice, update the first copy, then updating the second rejects with `ConcurrencyConflictError`.
  - "unique violation maps to domain error": `add` two promoters with the same tax ID rejects with `TaxIdAlreadyRegisteredError`; `add` the same id twice rejects with `AlreadyPromoterError`.
  - Use a valid NIF from the existing domain tests (`test/unit/domain/promoter.test.ts`).
- [ ] **Step 2: Run** `npm test -w @group2/promoter-service -- prisma-promoter-repository`. Expected: FAIL.
- [ ] **Step 3: Implement** `PrismaPromoterRepository`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(promoter): add Prisma promoter repository with optimistic concurrency`.

---

### Task 4: Promoter inbound HTTP (caller rules, validation, error mapping)

**Files:**
- Create: `services/promoter-service/src/adapters/http/auth.ts`, `validate.ts`
- Modify: `services/promoter-service/src/adapters/http/problem.ts`
- Test: `services/promoter-service/test/unit/http/auth.test.ts`, `validate.test.ts`, `problem.test.ts`

**Interfaces (Produces):**
- `auth.ts`:
  - `export const USER_ID_HEADER = 'X-User-Id'` and `SERVICE_NAME_HEADER = 'X-Service-Name'`;
  - `identify: RequestHandler` sets `res.locals.caller: Caller` (domain `Caller.from`, blank → undefined) on every request; it is mounted in `createApp` after `requestId`;
  - `requireUser: RequestHandler` → 401 if `caller.userId` is undefined;
  - `requireService(...names: string[]): RequestHandler` → 401 if there is no service name, 403 if it is not in `names`;
  - `requireCaller: RequestHandler` → 401 if there is neither a user nor a service;
  - `ALLOWED_SERVICES = { billing: 'tickets' } as const`.
- `validate.ts`: `validate<B, P, Q>(schemas: { body?: ZodType<B>; params?: ZodType<P>; query?: ZodType<Q> }): RequestHandler` stores the parsed values in `res.locals.input = { body, params, query }`. A typed accessor `input<B, P, Q>(res): { body: B; params: P; query: Q }`. On failure it throws `HttpProblem({ status: 400, title: 'Bad Request', detail: 'Request validation failed', errors })`, where `errors: { path: string; message: string }[]` (path joined with `.`, prefixed by `body`/`params`/`query`). `ProblemOptions` gains an optional `errors`, and `problem()` serialises it.
- `problem.ts`: the `errorHandler` maps `DomainError` (kind → 400/403/404/409, `type: urn:group2:problem:<code>`, `title` from `STATUS_CODES`, `detail` = message) and `ConcurrencyConflictError` (409, `urn:group2:problem:concurrency-conflict`).

- [ ] **Step 1: Write the failing tests** (supertest against `createApp({ logger: silent, registerRoutes })` with throwaway routes):
  - auth: no header → 401 problem+json; `X-User-Id: "   "` → 401; a user passes `requireUser`; `requireService('tickets')` with `X-Service-Name: tickets` → 200, with `reviews` → 403, with none → 401; `requireCaller` accepts either.
  - validate: a valid body reaches the handler typed; an invalid body → 400 with `errors[0].path === 'body.taxId'`; "rejects bad query": `?page=abc` with `z.coerce.number().int().min(1)` → 400 with path `query.page`; and repeated `?page=1&page=2` → 400 (the array fails the number schema).
  - problem: a route throwing `new TaxIdAlreadyRegisteredError()` → 409 with `type: 'urn:group2:problem:tax-id-already-registered'`; `PromoterNotFoundError` → 404; `TaxIdAccessDeniedError` → 403; `InvalidTaxIdError` → 400; `ConcurrencyConflictError` → 409.
- [ ] **Step 2: Run** `npm test -w @group2/promoter-service -- http`. Expected: FAIL.
- [ ] **Step 3: Implement** `auth.ts`, `validate.ts` and the `problem.ts` changes, and mount `identify` in `app.ts`.
- [ ] **Step 4: Run** all promoter tests (the existing `health.test.ts` must still pass). Expected: PASS.
- [ ] **Step 5: Commit** `feat(promoter): add caller rules, request validation and domain error mapping`.

---

### Task 5: Promoter composition root and "how to add an endpoint"

**Files:**
- Modify: `services/promoter-service/src/main/api.ts`, `src/adapters/http/app.ts` (only if `AppDeps` needs a change), `services/promoter-service/README.md`
- Test: `services/promoter-service/test/integration/example-endpoint.test.ts`

**Decisions:**
- `main/api.ts` does `createPrismaClient(config.DATABASE_URL)`, creates `new PrismaPromoterRepository(prisma)`, passes `readinessChecks: [databaseReadinessCheck(prisma)]` and a `registerRoutes` that today mounts nothing (it is commented with where `promotersRouter` goes), and calls `prisma.$disconnect()` in `shutdown` before `process.exit`.
- The example is a **test-only** route in `example-endpoint.test.ts`, because all real operations belong to issues #2–#5. It defines `GET /example/promoters/:promoterId` using `requireCaller`, `validate({ params: z.object({ promoterId: z.string().min(1) }) })` and a tiny inline query class that calls `repo.findById` and throws `PromoterNotFoundError`. Against the test database it asserts 200 with `{ promoterId, contactEmail }`, 404 problem+json for an unknown id, and 401 without headers.
- README section "How to add an endpoint": the 5 steps (command or query file in `application/` taking ports in its constructor → Zod schemas in `adapters/http/<feature>-schemas.ts` → router in `adapters/http/<feature>-router.ts` using `requireUser`/`requireService` + `validate` → mount it in `main/api.ts` `registerRoutes` → unit test with an in-memory fake of the port + one supertest integration test), pointing to `example-endpoint.test.ts`.

- [ ] **Step 1: Write the failing test** `example-endpoint.test.ts` as described.
- [ ] **Step 2: Run it.** Expected: FAIL until the pieces are imported correctly. If it passes at once, the earlier tasks already cover it: keep it as the worked example and go on.
- [ ] **Step 3: Update** `main/api.ts` and the README.
- [ ] **Step 4: Run** `npm test -w @group2/promoter-service`, `npm run build`, then `docker compose up --build promoter-api`. Expected: tests pass and `curl -i localhost:3001/health/ready` returns 200 with `"database":"ok"`. With `docker compose stop promoter-db` it returns 503 with `failing: ["database"]`.
- [ ] **Step 5: Commit** `feat(promoter): wire database into the composition root; document how to add an endpoint`.

---

### Task 6: Message contracts in `packages/contracts`

**Files:**
- Create: `packages/contracts/src/messaging.ts`, `packages/contracts/src/messages/{event-published,event-postponed,event-place-changed,event-cancelled,event-completed,booking-cancelled}.ts`, `packages/contracts/src/messages/index.ts`
- Modify: `packages/contracts/src/index.ts`
- Test: `packages/contracts/test/messages.test.ts`

**Interfaces (Produces):**
- `messaging.ts`: `EXCHANGES = { events: 'events', places: 'places' } as const`; `SERVICE_NAMES = { events: 'events', tickets: 'tickets', reviews: 'reviews' } as const`; `MESSAGE_TYPES = { EventPublished: 'EventPublished', … , BookingCancelled: 'BookingCancelled' } as const` (the routing key equals the type).
- For each message: `<name>PayloadSchema`, `<name>MessageSchema = messageHeaderSchema.extend({ type: z.literal('<Name>') }).extend({ payload: <name>PayloadSchema })`, and the types `<Name>Payload` and `<Name>Message`. Dates are `z.iso.datetime()` strings. Ids are `z.string().min(1)`, not `uuid()`: our ids are UUIDs, but Group 5's are not verified yet.
- Payload fields (spec §4.2, exact):
  - EventPublished: `eventId, promoterId, title, category, minAge (int|null), maxTickets (int>0), placeId, reservationId, startDateTime, endDateTime`
  - EventPostponed: `eventId, reservationId, previousStartDateTime, previousEndDateTime, newStartDateTime, newEndDateTime`
  - EventPlaceChanged: `eventId, previousPlaceId (nullable), newPlaceId, newReservationId, placeName, city, maxTickets`
  - EventCancelled: `eventId, reason, reservationId (nullable)`
  - EventCompleted: `eventId, completedAt`
  - BookingCancelled: `bookingId, eventId, promoterId, venueId, cancelledBy, reason`
- Category enum `['MUSIC','THEATER','SPORTS','CONFERENCE','OTHER']`.

- [ ] **Step 1: Write the failing tests**: for each schema, one valid example parses; a wrong `type` literal fails; a missing payload field fails; `EventCancelled` accepts `reservationId: null`.
- [ ] **Step 2: Run** `npm test -w @group2/contracts`. Expected: FAIL.
- [ ] **Step 3: Implement** the files.
- [ ] **Step 4: Run** the tests and `npm run build -w @group2/contracts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(contracts): add message schemas and messaging constants`.

---

### Task 7: Event persistence setup (Prisma 7, migration, Compose)

Same as Task 2, applied to `services/event-service` (copy the decisions; differences below).

**Files:** as Task 2 with `event-service` paths, plus the `event-migrate` Compose service (`event-api` and `event-worker` depend on it completing).

**Schema (`@@map` snake_case, all `DateTime` `@db.Timestamptz`):**
- `enum EventStatus { DRAFT PUBLISHED COMPLETED CANCELLED }` and `enum EventCategory { MUSIC THEATER SPORTS CONFERENCE OTHER }`.
- `Event` → `event`: `eventId @id`, `promoterId`, `title`, `description`, `category EventCategory`, `minAge Int?`, `maxTickets Int`, `status EventStatus`, `placeId String?`, `reservationId String? @unique`, `placeName String?`, `city String?`, `startDateTime`, `endDateTime`, `version Int @default(0)`, `createdAt`, `updatedAt`. Indexes: `@@index([status, category, city, startDateTime])`, `@@index([promoterId, status])`, `@@index([status, endDateTime])`, `@@index([promoterId, placeId, status])`.
- `OutboxMessage` → `outbox`: `id String @id @db.Uuid` (= messageId), `type`, `routingKey @map("routing_key")`, `payload Json`, `occurredAt`, `publishedAt DateTime?`, `attempts Int @default(0)`, `lastError String?`. Add `@@index([publishedAt, occurredAt])`. Name the table `outbox` and the model `OutboxMessage`, to avoid clashing with the `Outbox` port.
- `ProcessedMessage` → `processed_message`: `messageId String @id`, `processedAt DateTime @default(now())`.

- [ ] **Step 1: Write the failing tests**: `config.test.ts` requires `DATABASE_URL`; `connection.test.ts` checks that readiness passes and the three tables exist (`SELECT to_regclass('public.outbox')` is not null, and the same for `event` and `processed_message`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Install, write the schema, generate the migration** `init`, and apply the ignore and Docker changes.
- [ ] **Step 4: Run** the tests, typecheck, lint and format check. Expected: PASS.
- [ ] **Step 5: Verify** `docker compose up --build event-api event-worker`: `event-migrate` exits 0 and `event-api` is healthy.
- [ ] **Step 6: Commit** `feat(event): add Prisma schema (event, outbox, processed_message) and test database`.

---

### Task 8: Event repositories and UnitOfWork

**Files:**
- Create: `services/event-service/src/adapters/db/prisma-event-repository.ts`, `prisma-outbox.ts`, `prisma-processed-messages.ts`, `prisma-unit-of-work.ts`
- Test: `services/event-service/test/integration/db/*.test.ts` (one per class)

**Interfaces:**
- Consumes: the Task 1 ports; the Task 7 client and helpers; `Event.fromSnapshot/toSnapshot`.
- Produces: `PrismaEventRepository(db: PrismaDb)`, `PrismaOutbox(db: PrismaDb)`, `PrismaProcessedMessages(db: PrismaDb)`, `PrismaUnitOfWork(prisma: PrismaClient)`, where `type PrismaDb = PrismaClient | Prisma.TransactionClient` is exported from `prisma-client.ts`. The repositories are built on either the root client (reads outside a transaction) or the transaction client (inside `run`).

**Decisions:**
- `PrismaUnitOfWork.run(work)` is `prisma.$transaction(tx => work({ events: new PrismaEventRepository(tx), outbox: new PrismaOutbox(tx), processedMessages: new PrismaProcessedMessages(tx) }))`, with the default isolation (read committed). The version check protects against lost updates.
- `update` works as in Task 3 (`updateMany` on `eventId` + `version`). `add` with a duplicate `reservationId` is a programming error and is rethrown.
- `search` returns only `PUBLISHED` events. `city` matches case-insensitively (`mode: 'insensitive'`). `from` gives `startDateTime >= from`, `to` gives `startDateTime <= to`. The order is `startDateTime asc, eventId asc`, and `total` comes from `count` with the same `where`, in one `$transaction([findMany, count])` when not already inside a transaction (when it is, the two run in sequence).
- `markProcessed` does `createMany({ data: [{ messageId }], skipDuplicates: true })` and returns `count === 1`.
- `OutboxMessage.payload` is stored as given (already a plain JSON object).

- [ ] **Step 1: Write the failing tests** (`describeDb`, truncate before each). Build events with the domain factories used in `test/unit/domain/event.test.ts` (`Event.create` + `bookPlace`/`publish` to reach PUBLISHED; to reach COMPLETED, call `complete(now)` with `now` after the end).
  - event repo: round-trip `toSnapshot()`; "stale version" → `ConcurrencyConflictError`; `search` returns only PUBLISHED, filters by category, case-insensitive city and date window, paginates (`limit 2, page 2` of 3 → 1 item, `total 3`); `listByPromoter` with and without `status`; `findByReservationId`; `findEndedPublished(now, 10)` excludes future ends and non-PUBLISHED events; `hasCompletedEventAt` is true only for COMPLETED at that place.
  - outbox: `add` two messages, and `prisma.outboxMessage.findMany()` returns both with `publishedAt null`, `attempts 0`.
  - processed messages: the first `markProcessed('m1')` → true, the second → false.
  - unit of work: "commits event and outbox together" (`run` → `events.add` + `outbox.add`, both visible after); "rolls back event and outbox together" (`run` adds both, then throws → no rows in either table, and `run` rejects with the same error).
- [ ] **Step 2: Run** `npm test -w @group2/event-service -- db`. Expected: FAIL.
- [ ] **Step 3: Implement** the four classes.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(event): add Prisma repositories, outbox, processed messages and unit of work`.

---

### Task 9: Mapping domain events to integration messages

**Files:**
- Create: `services/event-service/src/application/integration-events.ts`
- Test: `services/event-service/test/unit/application/integration-events.test.ts`

**Interfaces (Produces):**
```ts
export class IntegrationEventMapper {
  constructor(newId: () => string = randomUUID, clock: () => Date = () => new Date()) {}
  /** One OutboxMessage per domain event; each payload is validated by its @group2/contracts schema (throws on mismatch). */
  toOutboxMessages(events: readonly EventDomainEvent[]): OutboxMessage[];
}
```
Each `OutboxMessage.payload` is the full message (header + payload): `{ messageId, type, occurredAt: ISO, schemaVersion: 1, payload: {...} }`. Its `routingKey` is `type`. Dates become ISO strings. `completedAt` comes from the domain event, not the clock.

- [ ] **Step 1: Write the failing tests**: one test per domain event type (build the event through the aggregate, then `pullDomainEvents()`), asserting `type`, `routingKey`, that `payload` parses with the matching `…MessageSchema`, and the exact field values (for example `EventCancelled` with `VENUE_CANCELLED` carries `reason: 'VENUE_CANCELLED'`). Pass a fixed `newId`/`clock` and assert `messageId`/`occurredAt`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with a `switch` on `event.type`. The `default` branch must be exhaustive (`const _never: never = event`).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(event): map domain events to integration messages for the outbox`.

---

### Task 10: Event inbound HTTP and composition root

Same as Tasks 4 and 5, applied to `services/event-service` (copy the decisions; differences below).

**Differences:**
- Event's `HttpProblem` has a positional constructor and `sendProblem`. Keep it, but **align it with the promoter's object form** (`new HttpProblem({ status, title, detail?, type?, errors? })`, `problem()`, and the `res.headersSent` guard), so the two services read alike for the endpoint authors. Update the existing `health.test.ts` accordingly.
- `auth.ts`: `res.locals.identity: { userId?: string; serviceName?: string }` (the Event domain uses plain strings: `event.assertOwnedBy(userId)`). It has `requireUser`, `requireService(...)` and `requireCaller`, plus `optionalUser` for public routes (`getEventDetails`: a DRAFT is visible only to its owner). `ALLOWED_SERVICES = { reviews: SERVICE_NAMES.reviews }`, imported from `@group2/contracts`.
- `main/api.ts` builds `PrismaEventRepository(prisma)`, `PrismaUnitOfWork(prisma)` and `IntegrationEventMapper`, adds `databaseReadinessCheck`, and disconnects Prisma on shutdown. `main/worker.ts` is unchanged (PR 3).
- The example endpoint test mounts `GET /example/events/:eventId` with `optionalUser`, and a tiny inline query that throws `EventNotFoundError` when the event is missing or not visible. It also includes one write example, `POST /example/events/:eventId/cancel`. That example runs `unitOfWork.run(tx => { load; event.assertOwnedBy; event.cancel(...); tx.events.update(event); tx.outbox.add(mapper.toOutboxMessages(event.pullDomainEvents())) })` and asserts that the outbox has one `EventCancelled` row. This is the command shape every write endpoint copies.
- README "How to add an endpoint" for the Event service includes the write shape above.

- [ ] **Step 1: Write the failing tests**: the Event equivalents of Task 4 Step 1 and Task 5 Step 1, plus the write example's outbox assertion and a 403 problem for a non-owner (`not-event-owner`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**, update `main/api.ts` and the README.
- [ ] **Step 4: Run** `npm test` (all workspaces), `npm run build`, then `docker compose up --build`. Expected: everything passes, and `/health/ready` on 3001 and 3002 returns 200 with `database: ok`.
- [ ] **Step 5: Commit** `feat(event): add caller rules, validation, error mapping and wire the database`.

---

### Task 11: Architecture decision records

**Files:**
- Create: `docs/adr/README.md` (index table: number, title, status, date), `docs/adr/0000-template.md`
- Create: `docs/adr/0001-monorepo-with-shared-contracts.md`, `0002-rich-ddd-aggregates-hexagonal.md`, `0003-api-and-single-worker-processes.md`, `0004-trust-gateway-identity-headers.md`, `0005-transactional-outbox-with-unit-of-work.md`, `0006-optimistic-concurrency-with-version.md` (design §6; only decisions worth recording)
- Modify: `docs/README.md` (link to `adr/README.md`)

**Decisions:**
- Template sections: `# NNNN. Title`, `Status` (Accepted / Superseded by NNNN), `Date`, `Context`, `Decision`, `Alternatives considered` (each with why it was rejected), `Consequences` (positive and negative), `References` (spec section, 11-28 or 12-05 design section, code path).
- The content comes from the 11-28 design (§4 approaches, §5 stack table, §6–§9) and the 12-05 design (§4, §9). Do not invent rationale that is not in those documents. Where a document gives none, write `Rationale not recorded`, and add a TODO for the team.
- `0004-trust-gateway-identity-headers.md` records the security model of design §9: per-route caller rules, what is already in place (non-root, no stack traces, body limit), what was rejected (`helmet`, rate limiting) and why, and the possible shared secret.
- Each ADR stays under one page.

- [ ] **Step 1: Write** the template, the index and the 6 ADRs.
- [ ] **Step 2: Verify** with `npm run format:check` (PASS) and that every ADR in the index links to an existing file (`grep -o '([0-9]\{4\}-[^)]*\.md)' docs/adr/README.md`, each path exists).
- [ ] **Step 3: Commit** `docs: add architecture decision records`.

---

## Final verification (before opening the PR)

- [ ] `npm ci && npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test:coverage` from the repo root. Expected: all pass, and coverage is ≥ 70% in every workspace.
- [ ] `docker compose up --build`. Expected: both migrate services exit 0, and both APIs report `database: ok` on `/health/ready`.
- [ ] Check that CI's `npm ci` step runs `postinstall` → `prisma generate` without a `DATABASE_URL`.
- [ ] Ask the user before pushing and opening the PR (title: `feat: persistence and inbound HTTP infrastructure (PR 1)`, body linking the design doc and listing what endpoint authors can now use).
