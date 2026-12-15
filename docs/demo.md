# Demo script

The final demo is 20 minutes, run by us, in the rubric's order, on the **integrated system**
(`deploy/integration/`): Group 4's Gateway, Users and broker, Group 5's real Places, and our subsystem, from
one configuration. Groups 1 and 3 publish nothing we can run yet, so our mocks stand in for them (blocker B6).

`scripts/demo.sh` runs the calls. Every request goes through Group 4's Gateway (http://localhost:8080) with a
token from Group 4's `POST /users/login`; the failures are real (Group 5's Places container is stopped or
paused). Every subcommand creates the data it needs, so steps run in any order and repeat.

## Before the demo

From a fresh clone (Docker with Compose and Node 24 for `npm install`; `jq` makes the output easier to read).
Group 4's part publishes fixed host ports (8080, 5672, 15672, 9090, 3001), which must be free:

```bash
git clone https://github.com/FEUP-DevOps-26-27/Group-2.git && cd Group-2 && npm install
(cd deploy/integration && docker compose up -d --build --wait && bash smoke.sh)   # one command; every line OK
scripts/demo.sh seed      # a promoter (Group 4 account), a venue at Group 5, events in DRAFT, DRAFT+place, PUBLISHED, CANCELLED
```

On Docker Desktop for Windows, prefix the `up` with `COMPOSE_BAKE=false` (Group 5 is built from its git
repository). If a host port of ours is taken, set it for the `up`: `G2_EDGE_PORT=8800 GRAFANA_PORT=3300`.

Open these tabs before starting:

| What                                             | Where                                                |
| ------------------------------------------------ | ---------------------------------------------------- |
| Grafana, dashboard "Event service"               | http://localhost:3000                                |
| Prometheus targets (ours)                        | http://localhost:9091/targets                        |
| RabbitMQ UI (`dcn_admin` / `local-dev-password`) | http://localhost:15672                               |
| GitHub: Actions, issues, pull requests           | https://github.com/FEUP-DevOps-26-27/Group-2/actions |

Start the dashboard traffic in a second terminal right after step 5, not before: it stops Places in the
middle of the run, which would disturb the resilience steps. `scripts/demo.sh traffic 300`; the panels fill
within a minute.

**Data survives a restart.** `docker compose down` then `docker compose up -d --wait` (in
`deploy/integration`): the events created by `seed` are still there (named volumes). Only `down -v` deletes
them.

## 1. The scenario

`(cd deploy/integration && bash e2e-scenario.sh)`, numbered steps 0-7, real services only:

0. Two Group 4 accounts log in (promoter, venue manager); the venue manager creates a venue at Group 5.
1. The promoter creates an event (our event service asks our promoter service synchronously).
2. We ask Group 5 for places (`GET /venues`), 3. book one (`POST /bookings`), 4. publish (`EventPublished`).
5. The venue manager cancels the booking at Group 5: `BookingCancelled` on Group 4's broker.
6. Our worker consumes it and cancels the event. 7. Group 5 consumes our `EventCancelled`.

`scripts/demo.sh flow` is the promoter's side alone, with every request and body printed: register,
create, request places, book, publish, postpone, and the outbox rows the worker published.

## 2. Three operations and the OpenAPI endpoints

The graders pick; each pick is one command:

```bash
scripts/demo.sh op postponeEvent      # creates what it needs, calls it, prints request, status and body,
                                      # then checks the answer against openapi/*.yaml
```

The last line is the OpenAPI check: the status is documented for that operation and the body matches the
documented schema (`... body matches #/components/schemas/Event ✓`), or it names the fields that do not.
`scripts/demo.sh op` alone lists the operations: every operation of the report, `getReviewEligibility`
included (it runs on the internal listener with `X-Service-Name: reviews`, which is never published).

To call by hand: `eval "$(scripts/demo.sh token)"` sets `GATEWAY`, `TOKEN`, `CLIENT_TOKEN`, `PROMOTER_ID`,
`VENUE_ID`, `DRAFT_ID` and `EVENT_ID` (PUBLISHED, with a place).

The files in `openapi/` are generated from the route definitions (`npm run openapi`); CI fails if they differ
from the code (`npm run openapi:check`). `npx @redocly/cli lint openapi/*.yaml` validates them.

## 3. Security: 401, then 403, then 200

`scripts/demo.sh security`, on `GET /events/{id}/places`:

1. Two logins at Group 4 (`demo-client@example.org`, `demo-promoter@example.org`) and the roles each token
   carries: `client`, and `client,promoter`.
2. No token: **401**, refused by Group 4's Gateway.
3. The `client` token: **403** `forbidden-role` from our service (the route requires `promoter`).
4. Another promoter: **403** `not-event-owner`.
5. The promoter who owns the event: **200** with the places.

Our services verify the RS256 tokens themselves against Group 4's keys (ADR 0010).

## 4. An event and the consumer reacting

`scripts/demo.sh cancel-booking`:

1. Creates, books and publishes an event.
2. Group 5's venue manager cancels the booking; Places publishes `BookingCancelled` on the `places` exchange.
3. Our worker consumes it and cancels the event: `CANCELLED`, the log `BookingCancelled handled`, and
   `EventCancelled` in the outbox, published on `events`.
4. Group 5 consumes our `EventCancelled` and logs `Ignored EventCancelled with no active Booking`: the
   booking was already cancelled by Group 5 itself, so its idempotent consumer has nothing to release. After
   `scripts/demo.sh op cancelEvent` (the promoter cancels) the same message releases the booking.

In the RabbitMQ UI, Queues: `g2.event-service.booking-cancelled` has one consumer, and its dead-letter queue
`g2.event-service.booking-cancelled.dlq` is empty. Duplicate deliveries are ignored (ADR 0008), as tested in
`services/event-service/test/integration/commands/handle-booking-cancelled.test.ts`.

## 5. Two resilience failures

**Circuit breaker:** `scripts/demo.sh breaker` (`docker compose stop g5-places`)

1. Places stopped: **503** `dependency-unavailable`.
2. Repeated failures open the breaker (at least 50 % errors over at least 5 calls in 10 s); the script prints
   the event API's `circuit_breaker_state` (1 = open).
3. Places running again, but the breaker is still open: **503** at once, without calling Places.
4. After the 10 s reset timeout, one call goes through and the breaker closes: **200**.

Grafana, row Resilience: _Circuit breaker state_ goes to open and back, _Breaker openings_ counts it.

**Timeout:** `scripts/demo.sh timeout` (`docker compose pause g5-places`): Places accepts the connection and
never answers; our client gives up after 2 s: **503** in about 2 s instead of hanging (Group 4's Gateway waits 3 s, so our 503 always
arrives first).

**Fallback to the stored place copy:** `scripts/demo.sh fallback`

1. Places running: the owner reads `GET /events/{id}` and the place name and city are refreshed from Places.
2. Places stopped: the same read still answers **200**, with the place copy stored in our database.
3. `event-api` logs `Places unavailable; returning the stored place copy`; in Grafana, row Resilience,
   _Dependency calls by outcome, and fallbacks_ shows the `stored-place-copy` fallback.

## 6. Dashboard traffic and the trace

`scripts/demo.sh traffic` (k6, `load/traffic.js`, through the Gateway: about 14 requests a second of 200,
401, 403, 404 and, while Places is stopped in the middle third, 503). At the end k6 prints a summary: one check
per expected status, `http_req_failed` (only the 503s while Places is down), `places_unavailable` and the p95.

1. Grafana, dashboard "Event service", row Overview per service: _Request rate by service_, _Error rate (4xx + 5xx)
   by service_ and _p95 latency by service_ move for event-api and promoter-api. The 401s are answered by Group 4's
   Gateway, so they do not reach our metrics. Row Latency: the _Request duration histogram_ shows the requests
   piling up at the 2 s client timeout while Places is stopped.
2. **From a graph or a log to its trace:** click a point of _Error rate (4xx + 5xx) by service_ and pick _Failed
   traces (Tempo)_ or _Logs of these errors (Loki)_. Or run `scripts/demo.sh timeout` and, in _Errors and
   warnings_, find the 503 line and click its `TraceID`: the call to Places is the 2 s span that timed out, while
   the database query took a few milliseconds. The same trace is in _Failed or slow requests (traces)_.
3. **Across the outbox and the broker:** after `scripts/demo.sh flow`, open the trace of
   `POST /events/:eventId/publish` (Explore, Tempo). It continues in `event-worker` with the span
   `EventPublished publish`: the trace context is stored with the outbox row and sent with the message.

## 7. CI, the secret scan, issues and pull requests

- **CI** (`.github/workflows/ci.yml`): open the latest green run on `main` and show the jobs `quality`
  (format, lint, typecheck, build, OpenAPI check, tests with the 50 % coverage gate), `secrets` and
  `docker-build`. A run that failed the gate:
  [run 48771889166](https://github.com/FEUP-DevOps-26-27/Group-2/actions/runs/48771889166) (coverage below
  50 %, pull request #45).
- **Secret scan:** the `secrets` job runs gitleaks over the whole history. Locally:
  `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact -v`.
- **Issues and pull requests:** one issue per operation, each with an assignee, and every change reaches
  `main` through a pull request:
  [issues](https://github.com/FEUP-DevOps-26-27/Group-2/issues?q=is%3Aissue),
  [pull requests](https://github.com/FEUP-DevOps-26-27/Group-2/pulls?q=is%3Apr).

## 8. Architecture walkthrough

`scripts/demo.sh architecture`, with the diagram open (`report/diagrams/png/architecture.png`):

1. **Diagram:** `docker compose ps` lists every service of the diagram running: Group 4, Group 5, ours.
2. **A command and a query:** `createEvent` is handled by `event-api`, `getPromoterProfile` by `promoter-api`.
3. **Communication, synchronous:** the `createEvent` request carries an `X-Request-Id`; the script prints the
   log lines with that id: `promoter-api` answered `GET /promoters/{id}` (the promoter check, on its internal
   listener) before `event-api` answered `POST /events` with 201. The asynchronous side is step 4.
4. **Data from another service:** the booking returns the `reservationId`, `placeName` and `city` from Group
   5; our event keeps a copy of the place name and city, and owner reads refresh it (step 5 shows the copy
   serving reads while Places is down).

## Between rehearsals

- `scripts/demo.sh places-up` if a step was interrupted (the script restarts Places when it exits normally).
- `(cd deploy/integration && docker compose down -v)` then `up` again starts from empty databases.

## Our subsystem alone

The root `docker-compose.yml` runs our subsystem with mocks of every other group (`docker compose up -d
--build --wait`), for development and the tests; it shares `observability/compose.yaml` with the integrated
system. It uses the same host ports, so stop one before starting the other.
