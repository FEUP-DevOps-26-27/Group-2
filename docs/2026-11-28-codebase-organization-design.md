# Group 2 (Promoters & Events): codebase organisation

| | |
|---|---|
| Date | 2026-11-28 |
| Status | Draft for group review. |
| Source | `G2_d1.pdf`, the Group 2 subsystem specification report. "Spec §x" below refers to its sections. The spec has two sections numbered 4.3; they are cited as "§4.3 Collaborations" and "§4.3 Main flows". |
| Scope | How the code is organised. No code exists yet. |

## 1. Intent and why

This document fixes how Group 2 organises the code of its two microservices (Promoter Service and Event Management Service) before anyone writes any: one repository, its folders, the layers inside each service, the technology choices, and which file implements which operation of the spec.

It is written for the five members of the group. The aim is that any of us can pick an operation from the spec, find where its code goes, and start building without asking the others. It will move into the repository (`docs/`) once the repository exists.

The spec says *what* the subsystem does. This document says *where the code for it lives*. Where the two disagree, the spec wins, and this document gets corrected.

## 2. Goals, non-goals, anti-goals

**Goals**

- Two services that can be built, tested, deployed and scaled independently (spec §3).
- Every operation in spec §2.1–2.3 maps to exactly one file, so work can be split without merge conflicts.
- Business rules (state machine, validation, whole-day bookings) can be unit-tested with no database, broker or HTTP.
- The subsystem runs locally with one command, without the other four groups, using mocks.
- Message schemas are defined once, and both the publisher and its tests use that single definition.
- The patterns from Richardson's *Microservices Patterns* that we use are named and each has a known place in the code (section 9).

**Non-goals**

- Production infrastructure (Kubernetes, cloud, autoscaling). Docker Compose is enough until the course says otherwise.
- Implementing anything owned by another group: gateway, authentication, broker, places, tickets, reviews.
- A frontend.
- Performance tuning beyond what the spec asks for (the catalogue "needs to scale and cache", §3.2 item 4).
- A general-purpose shared library. The only shared package holds message schemas.

**Anti-goals (things we will actively refuse to do)**

- The two services sharing a database, a schema or a table. Each has its own PostgreSQL instance.
- One service importing the other's code. The Event service talks to the Promoter service over REST only.
- Business logic in `packages/contracts`. It holds schemas and types, nothing that decides anything.
- Domain code that imports Express, Prisma, the broker client or `fetch`.
- Publishing to the broker directly from a request handler. Every message goes through the outbox table.
- Storing data owned by another group, except the place name and city copy the spec allows (§3.2 item 6).
- Secrets or environment-specific URLs in code or in the repository.

## 3. Constraints

**From the spec (already decided, not reopened here)**

- Two services, each with its own database (§3). Promoter Service owns `Promoter`; Event Management Service owns `Event`.
- Event lifecycle (§1.2): `DRAFT → PUBLISHED → COMPLETED | CANCELLED`. A DRAFT is deleted, never cancelled. COMPLETED and CANCELLED are final. Postponing and changing place keep the event PUBLISHED.
- Identity (§2): the Gateway forwards the user id as `X-User-Id`, and that id *is* the `promoterId`. Commands never take `promoterId` as a parameter. Ownership is checked locally (`event.promoterId == X-User-Id`).
- Only `createEvent` calls the Promoter Service (§3.2 item 5).
- REST API as listed in §4.1. `completeEvent` has no endpoint. No path of ours starts with `/venues`.
- Messages (§4.2): common header plus `EventPublished`, `EventPostponed`, `EventPlaceChanged`, `EventUpdated`, `EventCancelled`, `EventCompleted`, published to exchange `events` with routing key = message type. We consume `BookingCancelled` from exchange `places`.
- A state change and its message are written in one local transaction (transactional outbox, §3.2 item 3 and §4.3 Main flows). A separate process sends the message.
- Booking with Group 5 is synchronous. First booking: compensate with `DELETE /bookings/{bookingId}` if the save fails. Rebooking: never compensate; recover with `GET /bookings?eventId=` (§4.3 Main flows).
- Failure rules (§4.3 Main flows, "Failures"): a 409/422 from Group 5 is a business answer, passed to the promoter and not retried. A command fails with 503, changing nothing, only when Group 5 (or, for `createEvent`, the Promoter Service) cannot be reached. Group 3 down: edits that need the sold-ticket count fail with 503. Group 1 down: only rating queries fail with 503. Public catalogue queries depend on no other service. If only the place-copy refresh fails, the stored copy is used.
- Whole-day bookings (§1.3): Group 5 books whole days in `Europe/Lisbon`. `firstDay`/`lastDay` are the Lisbon dates of `startDateTime`/`endDateTime`, both included, computed on each call and never stored.
- Group 5 conventions are adopted (§4.4): UUID ids, ISO 8601 dates, errors as problem+json (RFC 9457).

**Owned by other groups (we depend on them, we do not decide them)**

| Group | Owns | What we need from them |
|---|---|---|
| 1 Reviews | ratings, reviews | An endpoint for an event's rating (reviews on request). They call our `getReviewEligibility` and consume `EventCompleted`. |
| 3 Tickets & Billing | tickets, prices, invoices | An endpoint with the number of tickets sold for an event. They consume four of our messages and call `getTaxId` / `getPromoterProfile` / `GET /events/{id}`. |
| 4 Gateway, Broker, Users | authentication, routing, the broker product, user names | `X-User-Id` on every forwarded request; the broker and exchange `events`; routing of our paths. |
| 5 Places | venues, bookings | `GET /venues`, `GET /venues/{venueId}`, `POST /bookings` (with `replacesBookingId`), `DELETE /bookings/{bookingId}`, `GET /bookings?eventId=`; called directly with `X-Service-Name: events`. They publish `BookingCancelled` and consume `EventCancelled`. |

**Project constraints**

- Five people, one semester.
- The team has already built a Node + Express + Docker Compose demo (the Apache Pulsar demo), so that stack costs nothing to learn.
- The course's CI/CD and deployment requirements are not known yet (see section 10).

## 4. Approaches

| | Approach | Verdict |
|---|---|---|
| **A** | **One repository with two independent services and a small shared contracts package (npm workspaces)** | **Chosen** |
| B | One repository per service, plus a third repository for contracts | Rejected |
| C | One repository, two services, no shared package (each service keeps its own copy of the message schemas) | Rejected |

**A (chosen).** One clone, one pull request can change a message schema together with the code that publishes it, one CI configuration, one `docker compose up`. Independence is kept by rule, not by repository boundaries: each service has its own `package.json`, Dockerfile, migrations and tests, and neither imports the other. The cost is that the "no cross-import" rule has to be enforced by us, because the repository layout alone does not prevent it.

**B (rejected).** It gives the strongest isolation, but every schema change becomes three pull requests and a version bump of a published package. For five people over one semester that is too much synchronisation work. The course will also probably give each group a single repository.

**C (rejected).** It avoids a shared package, but copied message schemas drift apart silently: nothing fails when one copy changes and the other does not. The message schemas are the one thing other groups depend on, so they need a single definition.

## 5. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node 24 LTS | Same runtime as the team's earlier demo; `fetch` is built in. |
| Language | TypeScript | Types for the domain model, ports and message schemas; mistakes show up at compile time. |
| HTTP framework | Express 5 | Known to the team; async handlers forward errors to the error middleware without wrappers. |
| Validation | Zod | One schema gives both the runtime check and the TypeScript type. Used for HTTP requests (schemas live in each service) and for messages (schemas live in `packages/contracts`). |
| Database | PostgreSQL, one instance per service | Database per service (spec §3). Transactions are needed for the outbox. |
| Data access | Prisma | Schema-first migrations; `$transaction` wraps the event write and the outbox write. |
| Calls to other groups | Built-in `fetch` with timeouts | No extra HTTP library. A timeout on every call is what makes the 503 rules enforceable. |
| Broker client | One adapter behind a port: `amqplib` if Group 4 picks RabbitMQ, `pulsar-client` if they pick Pulsar | The spec uses RabbitMQ vocabulary ("exchange `events`", routing key = message type), but Group 4 owns the decision. Only the adapter changes. |
| API documentation | OpenAPI generated from the Zod schemas | The documentation cannot drift from the validation, and other groups get a machine-readable contract. |
| Error format | problem+json (RFC 9457) | Group 5's convention, adopted in spec §4.4. |
| Tests | Vitest + Supertest; Testcontainers for PostgreSQL | Fast unit tests; integration tests run against a real PostgreSQL, not a fake. |
| Logging | pino | Structured JSON logs, low overhead. |
| CI | GitHub Actions (**placeholder**) | To be confirmed when the course states its requirements. |
| Local and demo runs | Docker Compose (**placeholder**) | Same as the earlier demo; one command starts everything. To be confirmed, as above. |

## 6. Repo layout

```
/
├─ package.json                 npm workspaces: services/*, packages/*, mocks
├─ package-lock.json            one lockfile for the whole repo
├─ docker-compose.yml           both services, two Postgres instances, the broker, the mocks
├─ .github/workflows/           CI (placeholder)
├─ docs/                        this document and the spec
│
├─ packages/
│  └─ contracts/                message schemas only
│     ├─ package.json
│     └─ src/
│        ├─ header.ts           { messageId, type, occurredAt, schemaVersion }
│        ├─ event-published.ts
│        ├─ event-postponed.ts
│        ├─ event-place-changed.ts
│        ├─ event-cancelled.ts
│        ├─ event-completed.ts
│        ├─ booking-cancelled.ts   consumed, owned by Group 5
│        └─ index.ts
│
├─ services/
│  ├─ promoter-service/         own package.json, Dockerfile, prisma/, test/
│  └─ event-service/            own package.json, Dockerfile, prisma/, test/
│
└─ mocks/                       fake Group 1, 3 and 5 HTTP APIs for local development
```

Rules:

- `services/promoter-service` and `services/event-service` never import each other. Both may import `packages/contracts`. In practice only the Event service needs it, because the Promoter service has no broker.
- `packages/contracts` contains the Zod schemas and inferred types of the five published messages, the consumed `BookingCancelled`, and the common header. Nothing else.
- **Header field name.** The spec (§4.2) spells the timestamp `occuredAt`. That is a typo; the contracts package uses `occurredAt`, as agreed with Group 1 on 2026-12-08. Group 5 fixes it in `BookingCancelled` too.
- **`EventCompleted` carries `placeId`** (`{ eventId, placeId, completedAt }`), added at Group 1's request: they open reviews of the place to the event's attendees, and this message is their only source for it. The field is additive, so `schemaVersion` stays 1.
- `mocks/` is used only for local development and tests. It is never part of a deployed service.

What `docker-compose.yml` starts:

| Container | Built from | Role |
|---|---|---|
| `promoter-api` | `services/promoter-service` | Promoter REST API |
| `promoter-db` | PostgreSQL image | Promoter database |
| `event-api` | `services/event-service` (command: API) | Event REST API |
| `event-worker` | same image as `event-api` (command: worker) | Outbox relay, Event Ends job, `BookingCancelled` consumer |
| `event-db` | PostgreSQL image | Event database |
| `broker` | broker image (pending Group 4) | Message broker |
| `mocks` | `mocks/` | Fake Group 1, 3 and 5 APIs |

## 7. Module layout per service

Both services use a hexagonal layout (ports and adapters).

### Event service

```
services/event-service/
├─ src/
│  ├─ main/
│  │  ├─ api.ts                 REST API entry point
│  │  └─ worker.ts              outbox relay + "Event Ends" scheduled job + BookingCancelled consumer
│  ├─ domain/                   classic DDD model, imports no framework
│  │  ├─ event.ts               Event aggregate root: one method per operation
│  │  ├─ event-lifecycle.ts     EventLifecycle (transition table), CancellationReason
│  │  ├─ event-details.ts       EventDetails, EventCategory, TicketLimit, MinimumAge, EventEdit
│  │  ├─ event-schedule.ts      EventSchedule, BookingDays (firstDay / lastDay in Europe/Lisbon)
│  │  ├─ place.ts               Venue, PlaceBooking, BookingCancellation (Group 5 data)
│  │  ├─ domain-events.ts       EventPublished, EventPostponed, EventPlaceChanged, ...
│  │  └─ errors.ts              DomainError subclasses (kind → HTTP status)
│  ├─ application/
│  │  ├─ commands/              create-event, update-event, delete-event, book-place,
│  │  │                         publish-event, postpone-event, cancel-event, complete-event,
│  │  │                         handle-booking-cancelled
│  │  ├─ queries/               get-event-details, find-events, list-my-events, request-places,
│  │  │                         get-event-rating, get-review-eligibility
│  │  └─ ports.ts               EventRepository, PlacesClient, TicketsClient, ReviewsClient,
│  │                            PromoterClient, Outbox
│  ├─ adapters/
│  │  ├─ http/                  routes, auth middleware (X-User-Id, X-Service-Name),
│  │  │                         problem+json error mapper
│  │  ├─ db/                    Prisma repository + outbox table
│  │  ├─ clients/               places, tickets, reviews, promoter
│  │  └─ messaging/             broker publisher + consumer
│  └─ config.ts
├─ prisma/                      schema + migrations
├─ test/
│  ├─ unit/                     domain
│  └─ integration/              API + DB
└─ Dockerfile
```

### Promoter service

Same shape, much smaller. No worker and no broker.

```
services/promoter-service/
├─ src/
│  ├─ main/api.ts
│  ├─ domain/
│  │  ├─ promoter.ts            Promoter aggregate root, Caller
│  │  ├─ promoter-profile.ts    PromoterProfile, TaxId (NIF check digit), ContactEmail
│  │  └─ errors.ts
│  ├─ application/
│  │  ├─ commands/              register-promoter, update-promoter-profile
│  │  ├─ queries/               get-promoter-profile, get-tax-id
│  │  └─ ports.ts               PromoterRepository
│  ├─ adapters/
│  │  ├─ http/                  routes, auth middleware, problem+json error mapper
│  │  └─ db/                    Prisma repository
│  └─ config.ts
├─ prisma/
├─ test/unit, test/integration
└─ Dockerfile
```

### The layers

| Layer | Contains | May import |
|---|---|---|
| `domain/` | Classic DDD model. The `Event` and `Promoter` aggregate roots: each business operation is a method that checks its rules **and** applies the change (`event.publish(venue, now)`), so state can only change through them. Value objects (`TaxId`, `TicketLimit`, `EventSchedule`, `BookingDays`, `PlaceBooking`, ...), the life cycle (`EventLifecycle`), domain events and domain errors. Never does I/O: data from other groups is passed in as arguments. | Nothing outside `domain/`. No Express, Prisma, broker, `fetch` or `process.env`. |
| `application/` | One file per spec operation; thin. A command loads the aggregate through a port, fetches what it needs from other groups, calls one aggregate method, then saves the aggregate and the outbox messages in one transaction. It maps each domain event to its integration event (`packages/contracts`). `ports.ts` declares the interfaces the application needs from the outside world. | `domain/` and, for message types, `packages/contracts`. |
| `adapters/` | Implementations of the ports (Prisma, HTTP clients, broker) and the inbound HTTP layer (routes, authentication headers, error mapping). | `application/`, `domain/`, libraries. |
| `main/` | Composition root. Reads `config.ts`, builds the adapters, injects them into the commands and queries, starts the process. | Everything. |

**Dependency rule: `domain ← application ← adapters`.** Arrows point at what is depended on. The domain knows nobody. The application knows the domain and its own ports. Adapters know the application. Nothing inner imports anything outer. `main/` is the only place that knows every concrete class.

### Why this layout

- **The domain is testable without a database.** The life cycle, the business rules and the Lisbon day calculation are the parts most likely to be wrong, and they run in milliseconds as plain unit tests.
- **Rules cannot be bypassed.** The aggregates change their own state, so a command cannot, for example, publish an event without going through `Event.publish` and its checks. This is the rich domain model of Evans, Vernon and Richardson. It was chosen over a rules-only domain with the changes in the use cases, which was rejected because it lets a command change data without calling the rule (Fowler's "anemic domain model").
- **Each spec operation is one file in `application/`.** Section 8 is the full map. Five people can work on five operations without touching the same file.
- **Ports let fakes stand in for other groups.** Groups 1, 3 and 5 will not be ready when we need them. A fake `PlacesClient` in a test, or the `mocks/` container locally, replaces them without changing any command.
- **API and worker are two processes from one image.** The API can run several replicas. Exactly one worker runs, so the Event Ends job and the outbox relay never run twice at the same time.

### Notes for the builder

- **Command shape.** Every command follows the same steps: load the aggregate; check ownership (`event.assertOwnedBy(userId)`); fetch external facts (venue, tickets sold); call one aggregate method; save the aggregate and `pullDomainEvents()` (mapped to integration events) in one transaction. Multi-step operations expose their checks separately (`checkEdit`, `checkBooking`, `checkPostpone`) so they can run before Group 5 is called.
- **Transaction boundary.** Every command that changes an event and emits a message writes both inside one Prisma `$transaction`. How the two ports (`EventRepository`, `Outbox`) share that transaction is left to the builder (see section 10).
- **Data owned by the Event service:** an `event` table (the attributes of spec §1.3; timestamps stored in UTC; plus a `version` column for optimistic concurrency), an `outbox` table, and a table of processed message ids for the idempotent consumer (section 9). The Promoter service has a single `promoter` table with a unique `taxId` and a `version` column. The aggregates convert to and from these rows with `toSnapshot()` / `fromSnapshot()`.
- **Authentication middleware.** It trusts `X-User-Id` (set by the Gateway) and `X-Service-Name` (set by calling services). It authenticates nothing itself; that is Group 4's job. Outgoing calls to Group 5 send `X-Service-Name: events` (§4.4).
- **Error mapping** (`adapters/http`). Domain and port errors become problem+json responses:

  | Situation | Status | Fixed by the spec? |
  |---|---|---|
  | Not the owner; not a promoter; caller not allowed (`getTaxId`, `getReviewEligibility`) | 403 | Yes for `getTaxId` (§2.1); assumed for the rest |
  | Promoter or event does not exist | 404 | Yes (§2.1) |
  | Wrong state for the operation; capacity < `maxTickets`; `maxTickets` < tickets sold | 409 | Yes (§2.3, §4.3 Main flows) |
  | Group 5 refuses a booking | 409 or 422, passed through | Yes (§4.3 Main flows) |
  | Group 5, Group 3, Group 1 or the Promoter Service unreachable | 503 | Yes (§4.3 Main flows) |
  | Request fails validation | 400 | No, proposed |
  | Tax ID already registered | 409 | No, proposed |
  | Protected route without `X-User-Id` | 401 | No, proposed |

- **`config.ts`** reads everything from environment variables (database URL, broker URL, base URLs of Groups 1, 3, 5 and the Promoter service, timeouts, polling intervals) and fails at startup if one is missing.

## 8. Spec → code mapping

Paths are relative to `src/` of the service. "Ports" lists what the file uses and, in brackets, what for.

### Promoter service (spec §2.1)

| Operation | File | Endpoint (§4.1) | Access | Ports |
|---|---|---|---|---|
| `registerPromoter` | `application/commands/register-promoter.ts` | `POST /promoters` | Authenticated user | PromoterRepository |
| `updatePromoterProfile` | `application/commands/update-promoter-profile.ts` | `PUT /promoters/me` | Promoter | PromoterRepository |
| `getPromoterProfile` | `application/queries/get-promoter-profile.ts` | `GET /promoters/{promoterId}` | Authenticated user (contact email only) | PromoterRepository |
| `getTaxId` | `application/queries/get-tax-id.ts` | `GET /promoters/{promoterId}/tax-id` | Owner or Group 3 service, else 403 | PromoterRepository |

### Event service: queries (spec §2.2)

| Operation | File | Endpoint (§4.1) | Access | Ports |
|---|---|---|---|---|
| `getEventDetails` | `application/queries/get-event-details.ts` | `GET /events/{eventId}` | Public; DRAFT owner only | EventRepository; PlacesClient (`GET /venues/{venueId}` to refresh name and city on owner reads; stored copy if Group 5 is down) |
| `findEvents` | `application/queries/find-events.ts` | `GET /events?category=&city=&from=&to=&page=&limit=` | Public | EventRepository (PUBLISHED events only) |
| `listMyEvents` | `application/queries/list-my-events.ts` | `GET /me/events?status=` | Promoter | EventRepository |
| `requestPlaces` | `application/queries/request-places.ts` | `GET /events/{eventId}/places` | Owner, event in DRAFT | EventRepository; PlacesClient (`GET /venues` search) |
| `getEventRating` | `application/queries/get-event-rating.ts` | `GET /events/{eventId}/rating?includeReviews=` | Authenticated user | EventRepository; ReviewsClient (only if the event is COMPLETED, otherwise returns `{}`) |
| `getReviewEligibility` | `application/queries/get-review-eligibility.ts` | `GET /events/review-eligibility?venueId=&userId=` | Group 1 service only | EventRepository (does a COMPLETED event of that user exist at that place?) |

### Event service: commands (spec §2.3)

| Operation | File | Endpoint (§4.1) | Access | Ports |
|---|---|---|---|---|
| `createEvent` | `application/commands/create-event.ts` | `POST /events` | Promoter | PromoterClient (is the user a promoter?); EventRepository |
| `updateEvent` | `application/commands/update-event.ts` | `PUT /events/{eventId}` | Owner, DRAFT or PUBLISHED | EventRepository; PlacesClient (read venue capacity; Booking or Rebooking if `placeId` changes); TicketsClient (tickets sold, only if PUBLISHED and `maxTickets` is lowered or the place is replaced); Outbox, only if PUBLISHED (`EventPlaceChanged` if the place changed; `EventUpdated` if the title or `maxTickets` changed without a change of place) |
| `deleteEvent` | `application/commands/delete-event.ts` | `DELETE /events/{eventId}` | Owner, DRAFT | EventRepository; PlacesClient (`DELETE /bookings/{bookingId}` if booked; 404 counts as success) |
| `bookPlace` | `application/commands/book-place.ts` | `PUT /events/{eventId}/place` | Owner, DRAFT | EventRepository; PlacesClient (`GET /venues/{venueId}`, `POST /bookings`, and `DELETE /bookings/{bookingId}` as compensation on a first booking; Rebooking if already booked) |
| `publishEvent` | `application/commands/publish-event.ts` | `POST /events/{eventId}/publish` | Owner, DRAFT | EventRepository; PlacesClient (`GET /venues/{venueId}`: capacity check, refresh name and city); Outbox (`EventPublished`) |
| `postponeEvent` | `application/commands/postpone-event.ts` | `POST /events/{eventId}/postpone` | Owner, PUBLISHED | EventRepository; PlacesClient (Rebooking, only if the booked days change); Outbox (`EventPostponed`) |
| `cancelEvent` | `application/commands/cancel-event.ts` | `POST /events/{eventId}/cancel` | Owner, PUBLISHED | EventRepository; Outbox (`EventCancelled`). No call to Group 5: they cancel the booking when they consume the message. |
| `completeEvent` | `application/commands/complete-event.ts` | none (§4.1 note) | Scheduled job only | EventRepository; Outbox (`EventCompleted`) |

### Event service: asynchronous work (spec §4.2, §4.3 Main flows)

| Trigger | File | Entry point | Ports |
|---|---|---|---|
| `BookingCancelled` consumed (exchange `places`, routing key `BookingCancelled`) | `application/commands/handle-booking-cancelled.ts` | `adapters/messaging` consumer, started by `main/worker.ts` | EventRepository (find by `bookingId`; ignore if `cancelledBy` is `events` or the booking is not the event's current one; DRAFT loses its place data); Outbox (`EventCancelled`, reason `VENUE_CANCELLED`, if PUBLISHED); processed-message store (section 9) |
| Event Ends job (schedule) | `main/worker.ts` schedules it; each event is completed by `application/commands/complete-event.ts` | `main/worker.ts` | EventRepository (find PUBLISHED events whose `endDateTime` has passed); Outbox (through `complete-event`) |
| Outbox relay (polling) | `adapters/messaging` publisher, driven by `main/worker.ts` | `main/worker.ts` | Outbox (read unsent rows, mark as sent); broker publisher |

The Rebooking flow (§4.3 Main flows) is used by three commands: `book-place`, `update-event` and `postpone-event`. It must be written once and called from all three.

## 9. Pattern map

Pattern names follow Chris Richardson, *Microservices Patterns*.

**Already in the spec**

| Pattern | Where it lives |
|---|---|
| Decompose by subdomain | Two services: promoters (supporting subdomain) and events (core subdomain). Spec §3.2 item 1. `services/promoter-service`, `services/event-service`. |
| Database per service | `promoter-db` and `event-db` in `docker-compose.yml`; one `prisma/` folder per service. |
| API Gateway | Group 4. Our side is `adapters/http` auth middleware, which reads `X-User-Id`. |
| Remote procedure invocation (REST) | `adapters/http` (inbound) and `adapters/clients` (outbound to Groups 1, 3, 5 and the Promoter service). |
| Domain event | Recorded by the `Event` aggregate (`domain/domain-events.ts`) when its state changes; the commands map each one to its integration event (schemas in `packages/contracts`) and write it to the outbox. |
| Aggregate | `domain/event.ts` (`Event`, aggregate root of spec §1.3) and `domain/promoter.ts` (`Promoter`). Each business operation is a method of the aggregate. |
| Transactional outbox | `adapters/db` outbox table, written in the same `$transaction` as the event. |
| Polling publisher | The relay in `main/worker.ts` + `adapters/messaging` publisher. |
| Compensating action | `application/commands/book-place.ts`: deletes the first booking if the save fails. Not used after a Rebooking. |

**Added by this layout**

| Pattern | Where it lives |
|---|---|
| Hexagonal architecture (ports and adapters) | `application/ports.ts` and `adapters/*` in each service. |
| Repository | `EventRepository` and `PromoterRepository` ports; Prisma implementations in `adapters/db`. |
| Command/query split per operation | `application/commands/*` and `application/queries/*`. This is a code-level split. Both sides use the same database; it is not CQRS with a separate read model. |
| Value object | `TaxId`, `ContactEmail`, `EventDetails`, `TicketLimit`, `EventSchedule`, `BookingDays`, `PlaceBooking`, `Venue`, ...: immutable, compared by value, validated on creation. |
| State machine (transition table) | `domain/event-lifecycle.ts`: the life cycle of spec §1.2 as a table of allowed operations and next states, used inside the aggregate. A full State pattern (one class per state) was tried and dropped: the states carry no behaviour of their own. |
| Optimistic concurrency (optimistic offline lock) | `version` on both aggregates; the repository saves only if the stored version still matches, so two concurrent edits cannot overwrite each other. |
| Anti-corruption layer | `adapters/clients/*`: Group 1, 3 and 5 responses are translated into our value objects (e.g. Group 5's venue JSON → `Venue`), so their models do not leak into the domain. |

**Gaps to add (not in the spec; needed for the system to behave as the spec promises)**

| Pattern | Where it lives | Why |
|---|---|---|
| Idempotent consumer | A processed-message table in `adapters/db`, checked and written by `handle-booking-cancelled` in the same transaction as the state change. | Brokers deliver at least once. A repeated `BookingCancelled` must not act twice. |
| Circuit breaker + timeouts | `adapters/clients/*` (places, tickets, reviews, promoter). | Backs the 503 rules of §4.3 Main flows: a slow or dead dependency must produce a quick 503, not a hanging request. |
| Health check API | `GET /health` in `adapters/http` of both services. | Compose and any later orchestrator need to know when a service is ready. |
| Externalized configuration | `config.ts` reads environment variables; values come from Compose or CI. | Same image in every environment; no secrets in code. |
| Consumer-driven contract tests | Tests in `packages/contracts`. | A schema change that breaks a consumer fails in CI, not in the integration demo. |

## 10. What's left to the builder / open questions

**Blocked on other groups**

| # | Question | Owner | What it affects |
|---|---|---|---|
| Q1 | ~~RabbitMQ or Pulsar?~~ Resolved 2026-12-09: RabbitMQ 3.13, which Group 4's infrastructure (`group4/dcn_architecture`) runs. Updated 2026-12-12: their broker, with their rules. Exchanges (`events`, `places`, `g2.dlx`) are owned by Group 4 and we only check them; our queues start with `g2.`; dead letters go through `g2.dlx` ([ADR 0008](adr/0008-idempotent-consumer-and-dead-letter-queue.md)). | Group 4 | `adapters/messaging`. |
| Q2 | ~~Sold-tickets endpoint.~~ Resolved 2026-12-09, confirmed by Group 3: `GET /ticketing/events/{eventId}/sales` answers `{ eventId, maxTickets, taken, ticketTypes[] }`, and `taken` (integer ≥ 0, sold − returned + held) is the only field we read. A 404 means Group 3 has no record of the event, so 0 is taken. A 5xx or a timeout refuses the change (503), never 0. We send `X-Service-Name: events`. Client, mock (404 for an unknown event) and tests match. | Group 3 | `adapters/clients/tickets-client.ts` (`ticketsTaken`) and the Group 3 mock. |
| Q3 | ~~Rating and reviews endpoints.~~ Resolved 2026-12-09 from Group 1's OpenAPI: `GET /api/v1/ratings/events/{eventId}` and `GET /api/v1/reviews?eventId=&target=EVENT`. | Group 1 | `adapters/clients/reviews-client.ts`, the Group 1 mock. |
| Q4 | ~~Group 5 API and its error bodies.~~ Resolved 2026-12-09 from Group 5's `openapi.yaml`. Venues are `{ id, address.city, capacity, rating? }`, bookings are `{ id, … }`, and `POST /bookings` requires `promoterId`. The `DELETE` answers 409 `booking-ended` for an ended booking, which we treat as success. Errors use `type: /problems/<code>`. | Group 5 | `adapters/clients/places-client.ts`, the Group 5 mock. |
| Q5 | ~~Agreement on `occurredAt` (not `occuredAt`).~~ Resolved 2026-12-08: `occurredAt`, asked by Group 1; Group 5 fixes `BookingCancelled`. | Groups 1, 3, 5 | `packages/contracts/src/header.ts`. |
| Q6 | ~~How service callers identify themselves.~~ Resolved 2026-12-09. Services call each other directly with `X-Service-Name` (`events`, `tickets`, `reviews`, `places`). The Gateway validates the JWT, strips any client-sent `X-User-Id`, `X-User-Roles` and `X-Service-Name`, then sets `X-User-Id` and `X-User-Roles`. | Groups 1, 3, 4 | Auth middleware. |
| Q10 | ~~Envelope of `BookingCancelled`.~~ Resolved 2026-12-09, confirmed by Group 5: they publish our envelope `{ messageId, type, occurredAt, schemaVersion: 1, payload }` on the durable topic exchange `places`, routing key `BookingCancelled`, with payload `{ bookingId, eventId, promoterId, venueId, cancelledBy, reason? }` (`reason` omitted when absent) and AMQP properties `persistent`, `contentType: application/json`, `messageId`, `type`. `cancelledBy` is `events` or `venue-manager`; we ignore `events`. From our `EventCancelled` they read only `payload.eventId`. Their user routes move to RS256 JWT, but the internal listener keeps `X-Service-Name: events`, so our client does not change. The mock now sends `venue-manager`, omits an absent `reason`, and uses Group 5's `VenueType` values. | Group 5 | Nothing on our side. |
| Q11 | ~~Field names Group 3 reads from our messages.~~ Resolved 2026-12-09: Group 3 reads our names (`promoterId`, `placeId`, `newPlaceId`, the `new`/`previous` date fields), unwraps `payload` from the envelope, deduplicates on `messageId` and binds its own durable queue to our `events` topic exchange. It also consumes `EventCompleted` to expire tickets and needs only `eventId`; we already publish `{ eventId, placeId, completedAt }` (answered in our reply). Group 3 calls `GET /events/{eventId}` with `X-Service-Name: tickets` and treats a 404 as an event that cannot be sold. | Group 3 | Nothing on our side. |
| Q12 | ~~`EventUpdated { eventId, title, maxTickets }`.~~ Resolved 2026-12-09, confirmed by Group 3: sent when a PUBLISHED event changes title or maximum without changing place. Always send **both** fields with their current values, not only the one that changed. Group 3 uses `occurredAt` to ignore a message older than one it has applied. Implemented in #7. | Group 3 | `packages/contracts`, `updateEvent` (#7). |
| Q13 | ~~Publish only after Billing's `VenueChargePaid`.~~ Declined for this delivery (2026-12-09). Group 3 accepted and records it as a known limitation on its side too; we record it in our report. | Group 3 | `publishEvent` (#11), report. |
| Q14 | Promoter reviews of a place. Group 1 will support place reviews by promoters (confirmed 2026-12-09), but its `POST /api/v1/reviews` has no promoter flag yet, and how it calls `getReviewEligibility` is still to agree. | Group 1 | `getReviewEligibility` (#27). |
| Q15 | Gateway routing. Group 4's routes make only `GET /events` public, so `GET /events/{id}` needs a JWT, against our spec. They send `/events`, `/events/*`, `/promoters/*` and `/me/*` to a single "G2" target, although we have two services. Group 4 has nothing for us yet. | Group 4 | Report (security, routing). |
| Q16 | Message envelope. Group 4 suggested a different envelope for events on the shared broker. Decided 2026-12-12: keep ours, `{ messageId, type, occurredAt, schemaVersion: 1, payload }`, which Groups 3 and 5 already read (Q10, Q11). | Group 4 | Nothing on our side. |
| Q17 | `promoter` role. Agreed 2026-12-12: Group 4 adds a `promoter` role to Users and puts it in the token. Until it is in their `grantRole`, set it by hand in Adminer ([walkthrough](integration/group4-local.md)). | Group 4 | Auth middleware, role checks. |

**Blocked on the course**

| # | Question | What it affects |
|---|---|---|
| Q7 | CI/CD requirements (which tool, which stages, required quality gates). | `.github/workflows/`; GitHub Actions is a placeholder. |
| Q8 | Deployment target for the final demo (Compose, Kubernetes, a provided server). | `docker-compose.yml` is a placeholder for anything beyond local runs. |
| Q9 | Whether the course provides the repository and imposes a structure. | Section 6. |

**Left to the builder (decide while building, then record here)**

- Scheduler interval of the Event Ends job, and the polling interval and batch size of the outbox relay.
- How `EventRepository` and `Outbox` share one transaction.
- Timeout values and circuit-breaker thresholds per client, and the library used for the breaker.
- The library that generates OpenAPI from Zod.
- The exact Prisma schema: column types, indexes for `findEvents` (status, category, city, dates) and for `getReviewEligibility` (promoter, place, status).
- ~~How the Lisbon dates are computed~~ Done: `BookingDays` in `domain/event-schedule.ts` uses `Intl` with the `Europe/Lisbon` time zone; unit tests cover both daylight-saving changes.
- Response bodies not fixed by the spec: the page envelope of `findEvents`, the body of `getReviewEligibility`, the body of `getEventRating`.
- Exchange type, queue name and acknowledgement policy for consuming `BookingCancelled`.
- Shape of the mocks (one process or three) and how they simulate failures.
