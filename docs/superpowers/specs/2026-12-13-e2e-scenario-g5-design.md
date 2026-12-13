# End-to-end scenario with Group 5's real Places service (#39, scenario S1)

- **Date:** 2026-12-13
- **Issue:** #39 (assignee: frutastontas)
- **Branch:** `feat/39-e2e-scenario`
- **Status:** approved 2026-12-13 (with the `dcn_admin` workaround)

## 1. Intent

Rubric, Integration: "a numbered end-to-end scenario across our subsystem and another group's, run against real
services (no mocks); requests come through G4's Gateway with a token issued by G4's Users service, and events
go through the shared broker".

What we have today does not pass:
- `scripts/demo.sh flow` uses our mocks (Places and tokens).
- `deploy/integration/smoke.sh` uses G4's real platform, but only checks 401 and 403 and a queue consumer.
- G5 is still a mock in `deploy/integration` (blocker B6).
- The pinned G4 commit (`be9aaf0`) predates the `promoter` role, so no promoter can act through the Gateway
  (blocker B2).

This work runs **scenario S1** on the **local integrated stack only** (user decision, 2026-12-13; not AWS). It
crosses G2 and G5 (Places, real code), through G4's real Gateway, Users and broker.

## 2. Research findings (2026-12-13)

**Group 4** (`group4`, main `b2a4d3f`)
- The roles are `client`, `promoter`, `venue-manager` and `admin`, added in `afc7f48` and `d8d1b59`.
- Granting a role locally: `docker compose exec users node -e "require('./src/index.js').handler({task:'grantRole',email,add:[...]})"`.
- The local Gateway (`local-gateway/server.js`) forwards `/venues/*` to `G5_URL` when it is set.
- The broker definitions are unchanged since `be9aaf0`. User `g5-places` may configure only `^(g5\..+|places)$`.

**Group 5** (`feup.devops.places`, main `846031b`)
- Dockerfile and a standalone compose. The latter is not includable: it brings its own Postgres, RabbitMQ,
  Grafana and nginx, and uses fixed ports.
- Env: `DATABASE_URL`, `RABBITMQ_URL`, `JWKS_URI`, `JWT_ISSUER`, `JWT_AUDIENCE`; ports 3000 (public) and
  3001 (internal).
- Migrations run on start. `/health/ready` needs Postgres; RabbitMQ only makes it `degraded`.
- Routes:
  - `POST /venues` (venue-manager);
  - `GET /venues`, `GET /venues/{id}`;
  - `POST`, `GET` and `DELETE` on `/bookings`;
  - `DELETE /venues/{venueId}/bookings/{bookingId}` (venue-manager), which publishes `BookingCancelled`
    with `cancelledBy: venue-manager`.
- Envelope: `messageId`, `occurredAt`, `schemaVersion`, `payload`, the same as ours (agreed 2026-12-09).
- **The blocker:** G5's `assertTopology` declares the `events` and `places` exchanges, plus `places.dlx` and
  the queue `places.event-cancelled`. That breaks G4's rules (no declaring; names prefixed `g5.`). As
  `g5-places`, the declares are refused (ACCESS_REFUSED), so G5 publishes and consumes nothing.

## 3. Design

### 3.1 The G5 block (`deploy/integration/blocks/g5.yaml`)

Replaces the placeholder. It runs G5's real code, built from their repository at a pinned full commit
(`build.context: https://github.com/FEUP-DevOps-26-27/feup.devops.places.git#<sha>`).

| Service | What |
|---|---|
| `g5-places` | their image. `DATABASE_URL` → `g5-db`; `RABBITMQ_URL` → G4's `broker`; `JWKS_URI=http://gateway:8080/.well-known/jwks.json`; `JWT_ISSUER=http://localhost:8080`. Not published on the host |
| `g5-db` | `postgres:17-alpine`, named volume `g5-db-data` |

**The broker workaround (needs your OK).** Until G5 follows G4's rules, `g5-places` connects as G4's local
**`dcn_admin`**. That user may declare, so G5's topology is created and its messages flow. The workaround stays
in our local block only. It is written in the block, in `blockers.md` (new **B12**, "G5 declares exchanges and
unprefixed queues"), and in the report. G5 is told, with the exact lines.

### 3.2 Wiring

- `blocks/g4.yaml`: pin G4 to a commit with the `promoter` role (current main). `blocks/g4.env`: add
  `G5_URL=http://g5-places:3000`.
- `blocks/g2.env`: `G2_PLACES_API_URL=http://g5-places:3000`. The Tickets and Reviews mocks stay.
- Blocker status: B2 done; B6 done for G5 (G1 and G3 stay mocks).

### 3.3 The scenario (`deploy/integration/e2e-scenario.sh`)

Next to `smoke.sh`, run from `deploy/integration` against the running stack. Every request goes through
G4's Gateway (`GATEWAY=http://localhost:8080`). It prints each numbered step: the call, its status and the key
fields.

0. **Setup:**
   - register and log in two G4 accounts: a promoter, and a venue manager (`grantRole` adds the roles);
   - the venue manager creates a venue in G5 (`POST /venues`);
   - the promoter registers with us (`POST /promoters`).
1. `POST /events`, as the promoter → **201** DRAFT. Synchronously, G2 asks its promoter service.
2. `GET /events/{id}/places` → **200**: G2 calls G5 `GET /venues` (sync), and the new venue is listed.
3. `PUT /events/{id}/place` → **200**: G2 books it at G5 (`POST /bookings`) and stores the place copy.
4. `POST /events/{id}/publish` → **204**: `EventPublished` goes through the outbox to exchange `events`,
   routing key `EventPublished`.
5. The venue manager cancels the booking at G5 (`DELETE /venues/{venueId}/bookings/{bookingId}`, through the
   Gateway) → G5 publishes `BookingCancelled` on `places`.
6. Our worker consumes it (`g2.event-service.booking-cancelled`) and cancels the event.
   `GET /events/{id}` → **CANCELLED**. `EventCancelled` is published on `events`; G5 consumes it
   (`places.event-cancelled`).
7. **Evidence:** the worker log line `BookingCancelled handled`, with the G5 `messageId`, and the broker
   queue counters (management API).

The script exits non-zero if any step fails. The same steps, as a table (endpoint, or exchange and routing
key), go into the report's integration section (issue #41, PR #32).

### 3.4 CI

The Integration workflow also runs `e2e-scenario.sh` after `smoke.sh`, so the scenario is proven on every
change to `deploy/`.

## 4. Tasks

- [x] T1. Assign #39 to frutastontas; branch `feat/39-e2e-scenario`.
- [x] T2. Pin G4 to current main; add `G5_URL`; check that `smoke.sh` still passes.
- [x] T3. `blocks/g5.yaml` (G5 at a pinned SHA, `g5-db`, `dcn_admin` workaround) and `G2_PLACES_API_URL`.
- [x] T4. `e2e-scenario.sh` (steps 0–7), run locally until green.
- [ ] T5. Integration workflow runs the scenario. **Waiting on B3** (Daniel): until the promoter service passes `jwksUrl`, step 0 (registerPromoter) answers 503, so CI would go red.
- [x] T6. Docs: `blockers.md` (B2 and B6 for G5 done, new B12), `docs/integration/` (how to run), and the
      README demo section, item 9.
- [x] T7. Draft message to G5 about B12, for you to send. I do not contact them myself.
- [ ] T8. PR, CI green, merge.

## 5. Risks

- **G5 changes under us:** pinning a commit protects us.
- **G5's real behaviour differs from our mock** (fields, statuses, the venue search parameters): T4 finds it.
  A fix on our side goes in its own commit; a fix on theirs goes into the B12 message.
- **Building G5 from git needs network** (Avast HTTPS scanning must stay off locally); CI is unaffected.

## 6. Findings while building (2026-12-13)

- **B5:** `deploy/compose.g2.yaml` had no promoter migrate, so the `promoter` table did not exist.
  `g2-promoter-migrate` was added.
- **Places' port:** our event service must call G5's **internal** listener (`:3001`). It accepts `/venues` and
  `/bookings` with `X-Service-Name: events`. The public `:3000` wants a Bearer token and refuses
  `X-Service-Name`.
- **B3:** still open, so `registerPromoter` through the Gateway answers 503. Steps 1–7 were verified with the
  promoter inserted by hand in the database (test only, not in the script). All steps passed, and G5 consumed
  our `EventCancelled`.
- **Docker Desktop on Windows:** `docker compose build` with a git build context fails under bake
  (`failed to evaluate path "https:..."`). `COMPOSE_BAKE=false` works. CI on Linux is unaffected.
