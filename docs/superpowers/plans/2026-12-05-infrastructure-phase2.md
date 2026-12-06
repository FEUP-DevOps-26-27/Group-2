# Infrastructure Phase 2 (outbound clients, circuit breaker, mocks, booking flow) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Endpoint authors of the Event service can call the Promoter service and Groups 1, 3 and 5 through ports, with a timeout and a circuit breaker on every call, run the whole thing locally against mocks, and reuse one Booking/Rebooking flow from `bookPlace`, `updateEvent` and `postponeEvent`.

**Architecture:** `application/ports.ts` gains four client ports (`PromoterClient`, `PlacesClient`, `TicketsClient`, `ReviewsClient`). `adapters/clients/` implements them on top of one `ResilientHttpClient` (`fetch` + `AbortSignal.timeout` + one `opossum` breaker per dependency); each concrete client validates the other group's JSON with Zod and translates it into our value objects (anti-corruption layer). Unreachable dependencies become `DependencyUnavailableError` (503); Group 5's business refusals become `PlacesRefusedError` (409/422, passed through). `application/booking-flow.ts` holds the spec's Booking/Rebooking flow. `mocks/` becomes a workspace: one Express process faking Groups 1, 3 and 5, with a fault switch for the breaker demo.

**Tech Stack:** Node 24, TypeScript (NodeNext ESM, `.js` import suffixes), Express 5, Zod 4, `opossum` 10 + `@types/opossum`, Vitest 3, supertest, pino.

**Spec:** `docs/2026-12-05-infrastructure-design.md` (§5 "PR 2", §9 "Rebooking"), on top of `docs/2026-11-28-codebase-organization-design.md` (§4.3 failure rules, §9 patterns). The spec of record for Group 5's behaviour is `G2_d1.pdf` §4.3 "Main flows" and §4.4.

## Global Constraints

- Event service only. Do not touch `services/promoter-service/` (a teammate owns it) — including its uncommitted `package.json` change in the working tree: never stage it.
- Only environment-specific values are env vars: `PROMOTER_SERVICE_URL`, `PLACES_API_URL`, `TICKETS_API_URL`, `REVIEWS_API_URL`. Timeouts and breaker settings are named constants in `adapters/clients/`. Remove `HTTP_TIMEOUT_MS` from `config.ts`.
- `domain/` imports nothing outside `domain/`. `application/` imports only `domain/` and `@group2/contracts` (no `fetch`, Express, pino, opossum). `fetch` and opossum appear only in `adapters/clients/`.
- Object-oriented style: classes; no loose exported helper functions in `domain/` and `application/`.
- Every outbound call sends `X-Service-Name: events` and, when there is a current request, its `X-Request-Id`.
- Failure rules (11-28 design §4.3, spec §4.3 "Failures"): timeout, network error, 5xx, malformed 2xx body or open breaker → `DependencyUnavailableError(dependency)` → **503**, problem type `urn:group2:problem:dependency-unavailable`. Group 5 409 (`days-taken`, `event-already-booked`, `venue-unlisted`, `booking-ended`) and 422 (`unknown-venue`, `unknown-booking`) → `PlacesRefusedError` → same status, problem type `urn:group2:problem:<code>`. 4xx never opens a breaker.
- Group 5 conventions (spec §4.4): UUID ids, ISO 8601 dates, errors in problem+json. The other groups' exact JSON is not published yet: each shape below is our best guess and lives in **one file per client** so a correction touches one file.
- Coverage ≥ 70% per workspace (`vitest.shared.ts`), now including `mocks`.
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Verify each task with, from the repo root: `npm run format:check && npm run lint && npm run typecheck && npm test -w <workspace>` (`SKIP_DB_TESTS=1` is allowed locally for event-service if Docker is slow; CI runs everything).

## Review Focus

1. **A dependency that accepts the connection but never answers.** Expected: the call fails with 503 after the client's timeout, not after the OS/socket timeout. Test: Task 2 "slow server → DependencyUnavailableError within timeout".
2. **A 4xx storm (e.g. promoters asking for unknown venues).** Expected: the breaker stays closed; only 5xx/timeouts/network errors count. Test: Task 2 "4xx responses do not open the breaker".
3. **Group 5 answers 2xx with an unexpected body** (missing `bookingId`, capacity as string). Expected: 503 `dependency-unavailable`, logged, never a crash or a `Venue` with `NaN` capacity. Test: Task 3 "malformed body → DependencyUnavailableError".
4. **Saving fails after Group 5 accepted a Rebooking** (version conflict from a concurrent edit). Expected: the save is retried with the booking id Group 5 reports, the new booking is never cancelled. Test: Task 4 "rebooking: retries save, never cancels".
5. **Compensation itself fails** (first booking; save fails; DELETE times out). Expected: the original save error reaches the caller (not the DELETE error), and the orphan booking id is logged at error level. Test: Task 4 "first booking: compensation failure is logged, save error rethrown".

---

### Task 1: Application errors, problem mapping and client ports

**Files:**
- Modify: `services/event-service/src/application/errors.ts`
- Modify: `services/event-service/src/application/ports.ts`
- Modify: `services/event-service/src/adapters/http/problem.ts`
- Test: `services/event-service/test/unit/application/errors.test.ts`, `services/event-service/test/unit/http/error-mapping.test.ts`

**Interfaces:**
- Produces (in `application/errors.ts`):
  - `class DependencyUnavailableError extends Error { readonly code = 'dependency-unavailable'; readonly dependency: Dependency; constructor(dependency: Dependency, cause?: unknown) }` — message `"<dependency> is unavailable; retry later"`, `cause` passed to `super(message, { cause })`.
  - `type Dependency = 'promoter-service' | 'places' | 'tickets' | 'reviews'`.
  - `class PlacesRefusedError extends Error { readonly kind: 'conflict' | 'unprocessable'; readonly code: string; constructor(kind, code: string, detail: string) }`.
- Produces (in `application/ports.ts`, appended):
  ```ts
  export interface ApplicationLogger {
    warn(obj: object, msg: string): void;
    error(obj: object, msg: string): void;
  }
  export interface PromoterClient { isPromoter(userId: string): Promise<boolean>; }
  export interface VenueSearch { days: BookingDays; minCapacity: number; city?: string | undefined; }
  export interface VenueOffer { venue: Venue; rating: number | null; }
  export interface BookingOrder { eventId: string; venueId: string; days: BookingDays; replacesBookingId?: string | undefined; }
  export interface CurrentBooking { bookingId: string; venueId: string; }
  export interface PlacesClient {
    getVenue(venueId: string): Promise<Venue>;               // unknown venue → PlacesRefusedError('unprocessable', 'unknown-venue')
    searchVenues(search: VenueSearch): Promise<VenueOffer[]>;
    book(order: BookingOrder): Promise<string>;              // returns the new bookingId
    cancelBooking(bookingId: string): Promise<void>;         // 404 counts as success
    findCurrentBooking(eventId: string): Promise<CurrentBooking | null>;
  }
  export interface TicketsClient { ticketsSold(eventId: string): Promise<number>; }
  export interface ReviewSummary { reviewId: string; rating: number; comment: string | null; createdAt: string; }
  export interface EventRating { averageRating: number | null; reviewCount: number; reviews?: ReviewSummary[] | undefined; }
  export interface ReviewsClient { getEventRating(eventId: string, includeReviews: boolean): Promise<EventRating>; }
  ```
  Every port method that talks to another service throws `DependencyUnavailableError` when it cannot be reached (say so in one JSDoc line on each interface). A pino `Logger` satisfies `ApplicationLogger` structurally.

- [ ] **Step 1: Write the failing tests**

In `errors.test.ts`: `DependencyUnavailableError('places', cause)` has `code === 'dependency-unavailable'`, `dependency === 'places'`, `cause === cause`, message contains `places`; `PlacesRefusedError('conflict', 'days-taken', 'Days taken')` exposes `kind`, `code`, `message === 'Days taken'`.

In `error-mapping.test.ts`, add to the `errors` table and the `it.each` cases:
- `dependency: new DependencyUnavailableError('places')` → 503, `type: 'urn:group2:problem:dependency-unavailable'`, title `'Service Unavailable'`.
- `placesConflict: new PlacesRefusedError('conflict', 'days-taken', 'The venue is taken')` → 409, `type: 'urn:group2:problem:days-taken'`, `detail: 'The venue is taken'`.
- `placesUnprocessable: new PlacesRefusedError('unprocessable', 'unknown-venue', 'No such venue')` → 422, `type: 'urn:group2:problem:unknown-venue'`.

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -w @group2/event-service -- test/unit/application/errors.test.ts test/unit/http/error-mapping.test.ts`
Expected: FAIL (`DependencyUnavailableError` is not exported).

- [ ] **Step 3: Implement the errors, the ports and the mapping**

`knownProblem` in `problem.ts` gets two branches next to `ConcurrencyConflictError`. A `DependencyUnavailableError` with status 503 is not logged as unhandled; log it at `warn` with `dependency` and `requestId` inside `errorHandler` (the cause is already logged by the client).

- [ ] **Step 4: Run the tests and typecheck**

Run: `npm run typecheck && npm test -w @group2/event-service -- test/unit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/application services/event-service/src/adapters/http/problem.ts services/event-service/test/unit
git commit -m "feat(event): client ports and dependency/refusal errors mapped to 503/409/422"
```

---

### Task 2: Resilient HTTP client (timeout + circuit breaker + header propagation)

**Files:**
- Create: `services/event-service/src/adapters/http/request-context.ts`
- Modify: `services/event-service/src/adapters/http/request-id.ts`
- Create: `services/event-service/src/adapters/clients/http-client.ts`
- Modify: `services/event-service/package.json` (deps `opossum@^10`, dev `@types/opossum@^8`; run `npm install` from the root so `package-lock.json` updates)
- Test: `services/event-service/test/unit/clients/http-client.test.ts`, `services/event-service/test/unit/http/request-id.test.ts`

**Interfaces:**
- Consumes: `DependencyUnavailableError`, `Dependency` (Task 1).
- Produces:
  - `request-context.ts`: `class RequestContext { static run<T>(ctx: { requestId: string }, fn: () => T): T; static current(): { requestId: string } | undefined }` on `AsyncLocalStorage`. The `requestId` middleware calls `next()` inside `RequestContext.run({ requestId: id }, ...)`.
  - `http-client.ts`:
    ```ts
    export interface BreakerSettings { errorThresholdPercentage: number; volumeThreshold: number; resetTimeoutMs: number; rollingCountTimeoutMs: number; }
    export const DEFAULT_BREAKER: BreakerSettings = { errorThresholdPercentage: 50, volumeThreshold: 5, resetTimeoutMs: 10_000, rollingCountTimeoutMs: 10_000 };
    export interface HttpClientOptions { dependency: Dependency; baseUrl: string; timeoutMs: number; breaker?: BreakerSettings; logger: Logger; }
    export interface HttpRequest { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string | number | boolean | undefined>; body?: unknown; headers?: Record<string, string>; }
    export interface HttpResponse { status: number; body: unknown; }   // body: parsed JSON, or null when empty / not JSON
    export interface HttpTransport { request(req: HttpRequest): Promise<HttpResponse>; }
    export type BreakerState = 'closed' | 'open' | 'half-open';
    export class ResilientHttpClient implements HttpTransport {
      static readonly SERVICE_NAME = 'events';
      constructor(options: HttpClientOptions);
      request(req: HttpRequest): Promise<HttpResponse>;
      get state(): BreakerState;
    }
    ```
- Behaviour: one `opossum` breaker per instance wrapping the `fetch` call, with opossum's own `timeout: false` (the timeout is `AbortSignal.timeout(timeoutMs)`). The wrapped action **throws** on network error, abort/timeout and status ≥ 500, and **returns** for < 500. Any throw from `breaker.fire` (including opossum's open-circuit error) is rethrown as `DependencyUnavailableError(dependency, cause)` and logged at `warn` once with `{ dependency, method, path, err }`. Breaker `open`, `halfOpen` and `close` events are logged at `warn`/`info` with `{ dependency }`. Query values that are `undefined` are dropped. A JSON body sets `Content-Type: application/json`.

- [ ] **Step 1: Write the failing tests**

Tests start a real local `node:http` server on port 0 per test file whose handler is swapped per test; breaker settings in tests: `{ errorThresholdPercentage: 50, volumeThreshold: 2, resetTimeoutMs: 200, rollingCountTimeoutMs: 1_000 }`, `timeoutMs: 100`.

- `returns status and parsed JSON for 2xx` — server answers 200 `{"a":1}` → `{ status: 200, body: { a: 1 } }`.
- `returns 4xx responses without throwing` — 422 problem+json → `{ status: 422, body: { type: ... } }`.
- `5xx → DependencyUnavailableError` — `rejects.toBeInstanceOf(DependencyUnavailableError)` and `.dependency === 'places'`.
- `slow server → DependencyUnavailableError within timeout` — server waits 1 000 ms; assert the rejection arrives in < 500 ms.
- `connection refused → DependencyUnavailableError` — `baseUrl` of a closed port.
- `opens after repeated failures and then fails without calling the server` — two 500s; then `state === 'open'`; a third call rejects with `DependencyUnavailableError` and the server's request counter stays at 2.
- `half-opens after the reset timeout and closes on success` — after opening, wait 250 ms, server now answers 200; the call succeeds and `state === 'closed'`.
- `4xx responses do not open the breaker` — five 404s in a row; `state === 'closed'`.
- `sends X-Service-Name and the current X-Request-Id` — inside `RequestContext.run({ requestId: 'req-1' }, ...)`, server records headers: `x-service-name === 'events'`, `x-request-id === 'req-1'`; outside any context, no `x-request-id` header.
- `builds the query string and drops undefined values` — `{ path: '/venues', query: { city: 'Porto', days: 2, x: undefined } }` → server sees `/venues?city=Porto&days=2`.

In `request-id.test.ts`: a route registered with `createApp` returns `RequestContext.current()?.requestId`; a request with `X-Request-Id: abc` gets `abc` back.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/unit/clients/http-client.test.ts test/unit/http/request-id.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `RequestContext`, the middleware change and `ResilientHttpClient`**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/unit`
Expected: PASS, no test slower than 2 s.

- [ ] **Step 5: Commit**

```bash
git add package-lock.json services/event-service/package.json services/event-service/src/adapters services/event-service/test/unit
git commit -m "feat(event): resilient HTTP client with timeout and circuit breaker"
```

---

### Task 3: Concrete clients (anti-corruption layer)

**Files:**
- Create: `services/event-service/src/adapters/clients/places-client.ts`
- Create: `services/event-service/src/adapters/clients/tickets-client.ts`
- Create: `services/event-service/src/adapters/clients/reviews-client.ts`
- Create: `services/event-service/src/adapters/clients/promoter-client.ts`
- Test: `services/event-service/test/unit/clients/places-client.test.ts`, `tickets-client.test.ts`, `reviews-client.test.ts`, `promoter-client.test.ts`, plus `test/support/fake-transport.ts`

**Interfaces:**
- Consumes: `HttpTransport`, `HttpRequest`, `HttpResponse` (Task 2); ports and errors (Task 1); `Venue`, `BookingDays` from `domain/`.
- Produces: `HttpPlacesClient implements PlacesClient`, `HttpTicketsClient implements TicketsClient`, `HttpReviewsClient implements ReviewsClient`, `HttpPromoterClient implements PromoterClient`. Each takes `(transport: HttpTransport)` and has a `static readonly TIMEOUT_MS` (Places 3 000, Tickets 2 000, Reviews 2 000, Promoter 2 000) that `main/api.ts` passes when it builds the transport.
- `test/support/fake-transport.ts`: `class FakeTransport implements HttpTransport { readonly requests: HttpRequest[]; respond(...responses: Array<HttpResponse | Error>): this }` — answers in order.

**Wire shapes (best guesses; one file each):**

| Port method | Request | Success | Other answers |
|---|---|---|---|
| `getVenue(id)` | `GET /venues/{id}` | 200 `{ venueId, name, city, capacity, rating? }` → `Venue.of({ placeId: venueId, ... })` | 404 → `PlacesRefusedError('unprocessable', 'unknown-venue', …)` |
| `searchVenues(s)` | `GET /venues?from={days.firstDay}&to={days.lastDay}&days={N}&minCapacity={s.minCapacity}&city={s.city}` where N = whole days from `firstDay` to `lastDay` inclusive | 200 array of the venue shape → `VenueOffer[]` (`rating` absent → `null`) | — |
| `book(o)` | `POST /bookings` body `{ venueId, eventId, firstDay, lastDay, replacesBookingId? }` | 201 `{ bookingId, ... }` → `bookingId` | 409/422 problem+json → `PlacesRefusedError(409→'conflict' / 422→'unprocessable', code, detail ?? title)` where `code` is the last segment of `type` after `/` or `:` (`".../days-taken"` → `days-taken`; missing `type` → `'booking-refused'`) |
| `cancelBooking(id)` | `DELETE /bookings/{id}` | 204 or 200 | 404 → success |
| `findCurrentBooking(eventId)` | `GET /bookings?eventId={id}` | 200 array; first item `{ bookingId, venueId }` or `null` if empty | — |
| `ticketsSold(eventId)` | `GET /events/{eventId}/tickets-sold` | 200 `{ eventId, ticketsSold }` (non-negative integer) | 404 → `0` (no tickets yet) |
| `getEventRating(eventId, inc)` | `GET /events/{eventId}/rating?includeReviews={inc}` | 200 `{ averageRating: number \| null, reviewCount, reviews? }` | 404 → `{ averageRating: null, reviewCount: 0 }` |
| `isPromoter(userId)` | `GET /promoters/{userId}` with header `X-User-Id: {userId}` | 200 → `true` | 404 → `false` |

Every response body is parsed with a Zod schema declared at the top of its client file (`z.looseObject` so extra fields are fine; `capacity`/`ticketsSold`/`reviewCount` are `z.number().int().nonnegative()`; ids `z.string().min(1)`). A 2xx body that fails parsing, and any status not listed above, → `DependencyUnavailableError(<dependency>)` with the Zod error or status as `cause`. Path segments are `encodeURIComponent`-escaped.

- [ ] **Step 1: Write the failing tests**

Per client, with `FakeTransport`: one test per table row (request method/path/query/body asserted from `transport.requests[0]`, the translated result asserted with `toEqual`), plus:
- `malformed body → DependencyUnavailableError` (places: 200 `{ venueId: 'v1', name: 'X', city: 'Porto', capacity: '100' }`; tickets: 200 `{ ticketsSold: -1 }`).
- `unexpected status → DependencyUnavailableError` (places `book`: 400).
- `transport error is propagated unchanged` (FakeTransport answers `new DependencyUnavailableError('places')`; the same instance is rejected).
- places `book` with `replacesBookingId` undefined sends no `replacesBookingId` key.
- places `book` 409 `{ type: 'https://places.example/problems/days-taken', title: 'Conflict', detail: 'Days taken' }` → `PlacesRefusedError` with `kind 'conflict'`, `code 'days-taken'`, message `'Days taken'`.
- places `searchVenues` with `BookingDays.between(2027-03-01T20:00Z, 2027-03-03T10:00Z)` → `days=3`.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/unit/clients`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement the four clients**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/unit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/adapters/clients services/event-service/test
git commit -m "feat(event): Places, Tickets, Reviews and Promoter clients (anti-corruption layer)"
```

---

### Task 4: Booking/Rebooking flow (application service)

**Files:**
- Create: `services/event-service/src/application/booking-flow.ts`
- Test: `services/event-service/test/unit/application/booking-flow.test.ts`

**Interfaces:**
- Consumes: `PlacesClient`, `ApplicationLogger`, `BookingOrder` (Task 1); `BookingDays` (domain).
- Produces:
  ```ts
  export interface BookingRequest { eventId: string; venueId: string; days: BookingDays; currentReservationId: string | null; }
  export class BookingFlow {
    static readonly MAX_SAVE_ATTEMPTS = 3;
    constructor(places: PlacesClient, logger: ApplicationLogger);
    /** Books (or rebooks) with Group 5, then calls `save(bookingId)`; returns what `save` returns. */
    bookAndSave<T>(request: BookingRequest, save: (reservationId: string) => Promise<T>): Promise<T>;
  }
  ```
  `save` is written by the command: it runs `unitOfWork.run(...)`, reloads the event, re-applies the domain method with the given reservation id and writes the outbox. Capacity and tickets-sold checks happen in the command **before** `bookAndSave` (spec: "fails with 409 before a booking is requested"). Explain both points in the class JSDoc with a short usage example, because three endpoint authors will copy it.

**Algorithm (spec §4.3 "bookPlace" and "Rebooking"):**
1. `bookingId = await places.book({ eventId, venueId, days, replacesBookingId: currentReservationId ?? undefined })`. A throw here (refusal or unavailable) propagates unchanged; nothing was saved and nothing is compensated.
2. **First booking** (`currentReservationId === null`): `try { return await save(bookingId) } catch (err) { compensate; throw err }`. Compensation = `places.cancelBooking(bookingId)`; if it throws, `logger.error({ eventId, bookingId, err: compensationError }, 'compensation failed: orphan booking at Group 5')` and still rethrow the **save** error.
3. **Rebooking** (`currentReservationId !== null`): never cancel. Up to `MAX_SAVE_ATTEMPTS` calls of `save(id)`; after a failed attempt (not the last), `logger.warn(...)`, then `id = (await places.findCurrentBooking(eventId))?.bookingId ?? id` — a throw from `findCurrentBooking` keeps the previous `id`. After the last failure, `logger.error({ eventId, bookingId: id, err }, 'rebooking accepted by Group 5 but not saved')` and rethrow the last save error.

- [ ] **Step 1: Write the failing tests**

With an in-memory `FakePlacesClient` (records calls; programmable results) and a spy logger:
- `first booking: books without replacesBookingId and saves the new id` — `book` resolves `'b-new'`; `save` receives `'b-new'`; result returned; `cancelBooking` not called.
- `first booking: compensates when save fails` — `save` rejects `err`; `bookAndSave` rejects with that same `err`; `cancelBooking` called once with `'b-new'`.
- `first booking: compensation failure is logged, save error rethrown` — `cancelBooking` rejects; rejection is the save error; `logger.error` called with an object containing `bookingId: 'b-new'`.
- `refusal: nothing saved, nothing cancelled` — `book` rejects `new PlacesRefusedError('conflict','days-taken','x')`; rejected with it; `save` and `cancelBooking` never called.
- `rebooking: sends replacesBookingId` — `currentReservationId: 'b-old'` → `book` received `replacesBookingId: 'b-old'`.
- `rebooking: retries save, never cancels` — `save` rejects once with `new ConcurrencyConflictError('Event','e1')` then resolves; `findCurrentBooking` returns `{ bookingId: 'b-new', venueId: 'v1' }`; result returned; `save` called twice; `cancelBooking` never called.
- `rebooking: uses the id Group 5 reports on retry` — first `save` fails, `findCurrentBooking` returns `'b-other'`; second `save` received `'b-other'`.
- `rebooking: gives up after MAX_SAVE_ATTEMPTS` — `save` always rejects; `save` called 3 times; last error rethrown; `logger.error` called; `cancelBooking` never called.
- `rebooking: recovery lookup failing keeps the known id` — `findCurrentBooking` rejects; second `save` still receives `'b-new'`.

- [ ] **Step 2: Run to see them fail**

Run: `npm test -w @group2/event-service -- test/unit/application/booking-flow.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `BookingFlow`**

- [ ] **Step 4: Run the tests**

Run: `npm test -w @group2/event-service -- test/unit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/event-service/src/application/booking-flow.ts services/event-service/test/unit/application/booking-flow.test.ts
git commit -m "feat(event): shared Booking/Rebooking flow with compensation and save retry"
```

---

### Task 5: Mocks workspace (Groups 1, 3, 5)

**Files:**
- Create: `mocks/package.json` (`@group2/mocks`, private, `type: module`; scripts `build`, `dev` (`tsx watch src/main.ts`), `start`, `lint`, `typecheck`, `test`, `test:coverage` like the other workspaces; deps `express`, `zod`; dev `@types/express`)
- Create: `mocks/tsconfig.json`, `mocks/vitest.config.ts` (shared config, coverage excludes `src/main.ts`)
- Create: `mocks/src/app.ts`, `mocks/src/places.ts`, `mocks/src/tickets.ts`, `mocks/src/reviews.ts`, `mocks/src/faults.ts`, `mocks/src/main.ts`
- Create: `mocks/Dockerfile` (same multi-stage style as the event service; non-root; port 4000)
- Modify: `mocks/README.md`, root `package.json` (`workspaces` adds `"mocks"`), `.github/workflows/ci.yml` (`discover` also lists `mocks/Dockerfile`; the matrix builds `<dir>/Dockerfile`)
- Test: `mocks/test/places.test.ts`, `mocks/test/tickets-reviews.test.ts`, `mocks/test/faults.test.ts`

**Interfaces:**
- Produces: `createMockApp(): Express` (fresh in-memory state per call, so tests are isolated). Routers mounted at `/places`, `/tickets`, `/reviews`, so each env var points at its own prefix (`PLACES_API_URL=http://mocks:4000/places`). Same wire shapes as Task 3's table — the mocks are the other side of that table.
- State: three seeded venues with fixed UUIDs, listed in the README (one in Porto capacity 500, one in Lisbon capacity 2 000, one in Porto capacity 50); bookings in a `Map`.
- Group 5 rules (spec §4.3, §4.4):
  - `POST /bookings`: zod-validate body (400 problem on failure); unknown venue → 422 `unknown-venue`; `replacesBookingId` given but not a live booking → 422 `unknown-booking`; event already has a live booking and no `replacesBookingId` → 409 `event-already-booked`; another live booking at the same venue overlapping `[firstDay,lastDay]` (ignoring the one being replaced) → 409 `days-taken`; otherwise 201 `{ bookingId: randomUUID(), venueId, eventId, firstDay, lastDay }`, and the replaced booking is removed in the same step.
  - Problem `type` is `https://places.mock/problems/<code>`, content type `application/problem+json`.
  - `GET /venues` filters by `city` (case-insensitive) and `capacity >= minCapacity` and ignores dates; `GET /bookings?eventId=` returns `[]` or a one-element array.
- Group 3: `GET /tickets/events/:eventId/tickets-sold` → `{ eventId, ticketsSold }` from a map (default 0); `PUT /tickets/__mock/tickets-sold/:eventId` body `{ ticketsSold }` sets it.
- Group 1: `GET /reviews/events/:eventId/rating` → `{ averageRating: 4.2, reviewCount: 2, reviews? }` (two fixed reviews when `includeReviews=true`).
- Faults (`faults.ts`), for the circuit-breaker demo: `PUT /__mock/faults/:target` with `{ mode: 'ok' | 'fail' | 'slow', delayMs?: number }` (`target` ∈ `places`, `tickets`, `reviews`); `fail` → every request of that target answers 503 problem+json; `slow` → waits `delayMs` (default 5 000) then answers normally. `GET /__mock/faults` returns the current modes. `GET /health/live` → 200.

- [ ] **Step 1: Write the failing tests** (supertest against `createMockApp()`)

- `places`: get a seeded venue; 404 unknown venue; search by city and minCapacity; first booking 201; second booking of same event without replaces → 409 `event-already-booked`; overlapping days at same venue for another event → 409 `days-taken` with `type` ending in `/days-taken`; rebooking with `replacesBookingId` → 201 and `GET /bookings?eventId=` returns only the new one; unknown `replacesBookingId` → 422 `unknown-booking`; unknown venue on booking → 422 `unknown-venue`; `DELETE` → 204, then `DELETE` again → 404; invalid body → 400.
- `tickets-reviews`: default `ticketsSold` 0; after the `PUT`, the set value; rating without and with `includeReviews=true`.
- `faults`: `fail` on `places` makes `GET /places/venues` 503 while `/tickets/...` still 200; `ok` restores; `slow` with `delayMs: 50` delays at least 50 ms; unknown target → 404; bad mode → 400.

- [ ] **Step 2: Run to see them fail**

Run: `npm install && npm test -w @group2/mocks`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement the mocks, the Dockerfile, the README and the CI discovery change**

README: how to run (`npm run dev -w @group2/mocks`, Compose), the seeded venue ids, the fault endpoint with a curl example of opening the event service's Places breaker.

- [ ] **Step 4: Run the checks**

Run: `npm run format:check && npm run lint && npm run typecheck && npm run test:coverage -w @group2/mocks`
Expected: PASS, coverage ≥ 70%.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json mocks .github/workflows/ci.yml
git commit -m "feat(mocks): fake Groups 1, 3 and 5 with fault injection for the breaker demo"
```

---

### Task 6: Wiring, configuration, Compose and docs

**Files:**
- Modify: `services/event-service/src/config.ts` (the four URLs required `z.url()`; remove `HTTP_TIMEOUT_MS`), `services/event-service/test/unit/config.test.ts`
- Modify: `services/event-service/src/main/api.ts`
- Modify: `.env.example`, `docker-compose.yml`
- Modify: `services/event-service/README.md` ("Calling another service" section)
- Create: `docs/adr/0007-timeout-and-circuit-breaker-on-outbound-calls.md`; modify `docs/adr/README.md`
- Test: `services/event-service/test/integration/clients-against-mocks.test.ts`

**Interfaces:**
- Consumes: everything above. `main/api.ts` builds one `ResilientHttpClient` per dependency (`dependency`, `baseUrl` from config, `timeoutMs` from the concrete client's `TIMEOUT_MS`, `logger`), the four clients, and `new BookingFlow(places, logger)`, and keeps them alongside `events`/`unitOfWork` for `registerRoutes` (same `void` placeholder style as today, with the example comment updated to show `bookPlace` taking `places` and `bookingFlow`). No downstream is added to readiness checks (a down Group 5 must not take our API out of rotation; say so in a comment).
- Compose: new `mocks` service (build `mocks/Dockerfile`, port `4000`, healthcheck on `/health/live`); the `event-env` anchor gets `PLACES_API_URL: ${PLACES_API_URL:-http://mocks:4000/places}`, `TICKETS_API_URL: ${TICKETS_API_URL:-http://mocks:4000/tickets}`, `REVIEWS_API_URL: ${REVIEWS_API_URL:-http://mocks:4000/reviews}`; `event-api` depends on `mocks` (`service_started`). `.env.example` lines uncommented with those values.
- ADR 0007 (MADR template in `docs/adr/0000-template.md`): context = spec §4.3 failure rules; decision = per-dependency `AbortSignal.timeout` + `opossum` breaker, failures → 503, 4xx are business answers and never trip it; alternatives = no breaker (timeouts only), retries with backoff on synchronous calls (rejected: multiplies latency on a user request and can double-book on a non-idempotent `POST /bookings`), a service mesh (out of scope for Compose); consequences = constants per client, breaker state to be exported as metrics in phase 4.

- [ ] **Step 1: Write the failing tests**

`config.test.ts`: missing `PLACES_API_URL` → throws mentioning `PLACES_API_URL`; a valid env with the four URLs parses; `HTTP_TIMEOUT_MS` is no longer in the result.

`clients-against-mocks.test.ts` (no database; `@group2/mocks` added to event-service `devDependencies` as `"*"` so the test can `import { createMockApp } from '@group2/mocks'` — add `exports` to `mocks/package.json` pointing at `dist/app.js` + types, and add mocks to the root `build:packages` script so it is built before tests): start `createMockApp()` on port 0; build the real `ResilientHttpClient` + `HttpPlacesClient` against `http://127.0.0.1:<port>/places`; then:
- `getVenue` of a seeded id returns a `Venue` with the seeded capacity;
- `book` then rebook with `replacesBookingId` returns two different ids and `findCurrentBooking` returns the second;
- a second event booking overlapping days → rejects `PlacesRefusedError` with `code 'days-taken'`;
- `PUT /__mock/faults/places {mode:'fail'}`, then calls until the breaker opens (`state === 'open'`), and assert all rejections are `DependencyUnavailableError` (breaker settings: the test passes small `breaker` settings to the client).
Also one `HttpTicketsClient` and one `HttpReviewsClient` round trip.

- [ ] **Step 2: Run to see them fail**

Run: `SKIP_DB_TESTS=1 npm test -w @group2/event-service -- test/unit/config.test.ts test/integration/clients-against-mocks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement config, wiring, Compose, `.env.example`, README section and ADR 0007**

- [ ] **Step 4: Run the full verification**

Run: `npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test:coverage`
Expected: all PASS; coverage ≥ 70% in every workspace. Also `docker compose config -q` exits 0.

- [ ] **Step 5: Commit**

```bash
git add services/event-service mocks/package.json package.json package-lock.json .env.example docker-compose.yml docs/adr
git commit -m "feat(event): wire outbound clients and booking flow; mocks in Compose; ADR 0007"
```
