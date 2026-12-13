# Demo script

The final demo is 20 minutes, run by us, in the rubric's order. Each step lists the commands and what the
audience should see. `scripts/demo.sh` runs the calls: every subcommand creates the data it needs, so the
steps can run in any order and be repeated.

Requests go through our `edge` proxy (http://localhost:8000), the same entry point Group 4's Gateway uses.
Locally the mocks stand in for Groups 1, 3 and 5, and for Group 4's Users service (tokens).

## Before the demo

From a fresh clone (Docker with Compose is the only requirement; `jq` makes the output easier to read):

```bash
git clone https://github.com/FEUP-DevOps-26-27/Group-2.git && cd Group-2
cp .env.example .env
docker compose up -d --build --wait     # one command: services, databases, broker, mocks, observability
scripts/demo.sh seed                    # a promoter and events in DRAFT, DRAFT with a place, PUBLISHED, CANCELLED
```

Open these tabs before starting:

| What                                         | Where                                                     |
| -------------------------------------------- | --------------------------------------------------------- |
| Grafana, dashboard "Event service"           | http://localhost:3000                                     |
| RabbitMQ UI (`dcn_admin` / `local-dev-password`) | http://localhost:15672                                |
| GitHub: Actions, issues, pull requests       | https://github.com/FEUP-DevOps-26-27/Group-2/actions      |

Start the dashboard traffic in a second terminal right after step 5, not before: it calls Places and switches
the Places mock to `fail` and back, which would disturb the resilience steps. `scripts/demo.sh traffic 300`;
the panels fill within a minute.

**Data survives a restart.** `docker compose down` then `docker compose up -d --wait`: the events created
by `seed` are still there (named volumes). Only `docker compose down -v` deletes them. The mocks keep their
state in memory, so a restart empties their bookings and changes their token keys; the script asks for a new
token on every call.

## 1. The scenario

`scripts/demo.sh flow`: a promoter registers, creates an event, asks for places, books one, publishes the
event and postpones it. Each step prints the request, the status and the body. At the end the script lists the
messages the event service wrote to the outbox and the worker published (`EventPublished`, `EventPostponed`).

The scenario across groups, through Group 4's Gateway and with the other groups' real services, is #39.

## 2. Three operations and the OpenAPI endpoints

The operations are the ones of step 1: `registerPromoter` (promoter service), `createEvent`, `requestPlaces`,
`bookPlace`, `publishEvent` and `postponeEvent` (event service).

Each service serves its OpenAPI document; the same files are committed in `openapi/`:

```bash
curl -s localhost:3002/openapi.json | jq '.paths | keys'   # event service
curl -s localhost:3001/openapi.json | jq '.paths | keys'   # promoter service
```

The files are generated from the route definitions (`npm run openapi`); CI fails if they differ from the
code (`npm run openapi:check`).

## 3. Security: 401, then 403, then 200

`scripts/demo.sh security`, on `GET /events/{id}/places`:

1. The roles of the two tokens: `client` and `client,promoter` (decoded from the token payload).
2. No token: **401** `unauthenticated`.
3. The `client` token: **403** `forbidden-role` (the route requires `promoter`).
4. Another promoter: **403** `not-event-owner`.
5. The promoter who owns the event: **200** with the places.

The tokens are RS256 JWTs checked by our services against the issuer's keys (ADR 0010); with Group 4 they
come from `POST /users/login`.

## 4. An event and the consumer reacting

`scripts/demo.sh cancel-booking`:

1. Creates, books and publishes an event.
2. Group 5 (the mock) cancels the booking and publishes `BookingCancelled` on the `places` exchange.
3. The worker consumes it and cancels the event: the event is `CANCELLED`, the worker logs
   `BookingCancelled handled`, and the outbox holds `EventCancelled`, already published on `events`.

In the RabbitMQ UI, Queues: `g2.event-service.booking-cancelled` has one consumer, and its dead-letter queue
`g2.event-service.booking-cancelled.dlq` is empty. Duplicate deliveries are ignored (idempotent consumer,
ADR 0008), as tested in `services/event-service/test/integration/commands/handle-booking-cancelled.test.ts`.

## 5. Two resilience failures

**Circuit breaker:** `scripts/demo.sh breaker`

1. Places fails: **503** `dependency-unavailable`.
2. Repeated failures open the breaker (at least 50 % errors over at least 5 calls in 10 s).
3. Places is healthy again, but the breaker is still open: **503** without calling Places.
4. After the 10 s reset timeout, one call goes through and the breaker closes: **200**.

Grafana, row Resilience: _Circuit breaker state_ goes to open and back, _Breaker openings_ counts it.

**Timeout:** `scripts/demo.sh timeout`: Places answers after 6 s, our client gives up after 3 s: **503** in
about 3 s instead of hanging.

The Places mock can also be set by hand: `scripts/demo.sh fault fail`, `scripts/demo.sh fault slow 6000`,
`scripts/demo.sh fault ok`. Stopping the mocks container (`docker compose stop mocks`) gives the same 503.

**Fallback to the stored place copy:** depends on `getEventDetails` (#14, #20). With Places failing, the owner
reads `GET /events/{id}`: **200** with the stored place, a warning in the logs, and _Fallbacks (last 5 min)_
goes up.

## 6. Dashboard traffic and the trace

With `scripts/demo.sh traffic` running (it sends 200, 401, 403, 404 and, while Places fails in the middle
third of the run, 503):

1. Grafana, dashboard "Event service", row HTTP: _Request rate by route_, _p95 latency by route_ and
   _Error rate (4xx, 5xx)_ move. Row Per-service compares the event and promoter services.
2. **From a log to its trace:** run `scripts/demo.sh timeout`. In _Errors and warnings_, find the 503 line and
   click its `TraceID`: the trace shows the call to Places as the 3 s span that timed out, while the database
   query took a few milliseconds. The same trace is in _Slow requests (> 1 s)_.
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

## Between rehearsals

- `scripts/demo.sh fault ok` if a step was interrupted (the script restores Places when it exits normally).
- `docker compose down -v && docker compose up -d --build --wait` starts from empty databases.
