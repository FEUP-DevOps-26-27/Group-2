# @group2/event-service

Owns the Event entity (spec 2.2 and 2.3): creating, publishing, postponing, cancelling and completing events,
booking places, and querying events. The infrastructure is in place (database, outbox, caller rules, validation,
error mapping); the operations are being added one issue at a time.

## Processes

One image, two processes:

- API: `node dist/main/api.js` (default CMD), port `PORT` (default 3002).
- Worker: `node dist/main/worker.js` (compose overrides the command). Will run the outbox relay, the "Event Ends"
  scheduled job and the BookingCancelled consumer. Run exactly one replica.

## Run

From the repo root (after `npm install`):

```
npm run build -w @group2/contracts   # contracts compiles to dist; build it first
npm run dev -w @group2/event-service
npm run dev:worker -w @group2/event-service
npm test -w @group2/event-service     # needs Docker: starts a PostgreSQL with Testcontainers
SKIP_DB_TESTS=1 npm test -w @group2/event-service   # unit tests only, no Docker
```

Database: `npm run db:migrate -w @group2/event-service -- --name <change>` creates a migration after you edit
`prisma/schema.prisma` (needs `DATABASE_URL`); `db:deploy` applies them (Compose runs it in `event-migrate`).
The Prisma client is generated into `src/generated/` (git-ignored) by `build`, `test` and `typecheck`.

Docker (repo root as context): `docker build -f services/event-service/Dockerfile .`

## Environment

| Var                                                                    | Default     | Notes                            |
| ---------------------------------------------------------------------- | ----------- | -------------------------------- |
| NODE_ENV                                                               | development | development, test, production    |
| PORT                                                                   | 3002        |                                  |
| LOG_LEVEL                                                              | info        | pino level                       |
| HTTP_TIMEOUT_MS                                                        | 3000        | outbound HTTP timeout            |
| DATABASE_URL                                                           | none        | required                         |
| BROKER_URL                                                             | unset       | required once the adapter exists |
| PROMOTER_SERVICE_URL, PLACES_API_URL, TICKETS_API_URL, REVIEWS_API_URL | unset       | required once the clients exist  |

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
2. **Schemas** in `src/adapters/http/<feature>-schemas.ts` (Zod: body, params, query). Query values arrive as
   strings: use `queryInteger` (from `validate.ts`) for numbers, never `z.coerce.number()` / `z.coerce.boolean()`.
3. **Router** in `src/adapters/http/<feature>-router.ts`: caller rule (`requireUser`, `requireService(...)`,
   `requireCaller`, or none for public routes) → `validate({ body, params, query })` → `execute(...)` → response.
   Read the caller with `identity(res)` and the parsed input with `input(res)`.
4. **Wire it** in `src/main/api.ts` `registerRoutes`.
5. **Tests**: a unit test of the use case with in-memory fakes of the ports, and one supertest integration test.

Errors need no handling in the route: throw domain errors (400/403/404/409 by their `kind`, problem `type`
`urn:group2:problem:<code>`); a concurrent edit becomes 409 `concurrency-conflict`; validation failures are 400
with an `errors` list. Every write to an event goes through `update`, which fails if someone else saved it first.
