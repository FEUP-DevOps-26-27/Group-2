# @group2/event-service

Owns the Event entity (spec 2.2 and 2.3): creating, publishing, postponing, cancelling and completing events,
booking places, and querying events. Currently a skeleton: platform code only, no business features yet.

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
npm test -w @group2/event-service
```

Docker (repo root as context): `docker build -f services/event-service/Dockerfile .`

The service declares a dependency on `@group2/contracts` but does not import it yet.

## Environment

| Var                                                                    | Default     | Notes                            |
| ---------------------------------------------------------------------- | ----------- | -------------------------------- |
| NODE_ENV                                                               | development | development, test, production    |
| PORT                                                                   | 3002        |                                  |
| LOG_LEVEL                                                              | info        | pino level                       |
| HTTP_TIMEOUT_MS                                                        | 3000        | outbound HTTP timeout            |
| DATABASE_URL, BROKER_URL                                               | unset       | required once the adapters exist |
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
