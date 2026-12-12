# Group 4 integration: align with the Gateway, tokens and shared broker

- **Date:** 2026-12-12
- **Issue:** #48 (assignee: frutastontas)
- **Branch:** `feat/group4-integration`
- **Status:** approved 2026-12-12

## 1. Intent

Group 4 (G4) runs the platform every group plugs into:
- the API Gateway;
- the Users service, which signs the JWTs;
- the shared RabbitMQ broker (Amazon MQ, RabbitMQ 3.13).

On 2026-12-11 they published an integration guide. On the same day they published a local copy of their platform, in repo `FEUP-DevOps-26-27/group4`, commit `be9aaf0`.

This work makes the event service and the promoter service run correctly against that platform. That covers the token issuer and the JWKS, the broker rules G4 enforces, and the single base URL the Gateway forwards to. With it, the final demo on 2026-12-16 can go through G4's Gateway and broker, and rubric items on integration and shared infrastructure can point at a real, working path.

This is **work 1 of 3**. Work 2 is a G2 compose that other groups can include, with images on GHCR. Work 3 is a proposal for the cross-group compose, plus the information file G4 asked us for. Both get their own specs later and are out of scope here.

## 2. What G4 requires (research summary)

Sources:
- G4's integration guide (claude.ai artifact, version 2026-12-11);
- the G4 repo `README.md`;
- `dcn_architecture/local-broker/{README.md,definitions.json,rabbitmq.conf}`;
- `dcn_architecture/lib/dcn-stack.ts`.

**Gateway**
- AWS address: `https://lo3ybtubmd.execute-api.eu-north-1.amazonaws.com`. Locally: `http://localhost:8080`.
- It forwards `/events`, `/events/*`, `/promoters`, `/promoters/*`, `/me` and `/me/*`, path unchanged, to **one** G2 base URL. Locally that URL comes from the env var `G2_URL`; on AWS from `g2Url` in `cdk.json`.
- It forwards `Authorization` unchanged and sends no `X-User-*` headers.
- `GET /events` is public. Every other G2 route needs a valid token at the Gateway.
- Rate limit on AWS: 20 req/s, with bursts of 40.

**Tokens**
- RS256. The JWKS is at `<gateway>/.well-known/jwks.json`.
- `iss` is the Gateway address: `http://localhost:8080` locally.
- `aud` is `dcn-event-platform`.
- `sub` is the user's UUID.
- `roles` is a comma-separated string.
- Tokens last 1 h.
- Services must verify the token themselves and answer 401 or 403 as `application/problem+json`.

**Roles**
- G4 issues `client`, `venue-manager` and `admin` today.
- **G4 agreed (2026-12-12) to add `promoter`.** Our code keeps requiring `promoter`, so no change is needed here.

**Broker** (enforced by permissions in `definitions.json`)
- Our user is `g2-events`. Locally its password is `local-g2-events-password`. On AWS it connects with `amqps://…:5671`, and G4 sends the password privately.
- Permissions of `g2-events`:
  - configure `^(g2\..+|events)$`;
  - write `^(g2\..+|events|system\.logs)$`;
  - read `^(g2\..+|reviews|events|ticketing\.events|billing\.events|places)$`.
- All exchanges already exist and must not be declared. Groups check them with a passive declare (`checkExchange`). The exchanges are `events`, `places`, `reviews`, `ticketing.events`, `billing.events` and `system.logs`, all of type topic. `g2.dlx` also exists, and it is of type **direct**.
- Our queue names must start with `g2.`.
- Dead letters work like this:
  - each queue is declared with `x-dead-letter-exchange: g2.dlx` and `x-dead-letter-routing-key: <queue>`;
  - `<queue>.dlq` is bound to `g2.dlx` with key `<queue>`.
- A policy on `^g2\.` queues sets `max-length` 10000, `max-length-bytes` 50 MB, `overflow: reject-publish` and a TTL of 7 days.
- Per-user limits are 10 connections and 50 channels.
- The routing key is the event type.
- If the broker cannot be reached, the service must keep working and retry in the background.

**G4's local platform** (`docker compose up -d --build` in the G4 repo)
- It runs the Gateway on :8080, the Users service on :8082, and the broker on :5672 and :15672. The broker loads `definitions.json` through `rabbitmq.conf`, which contains `load_definitions = /etc/rabbitmq/dcn-definitions.json`.
- It also publishes :8081, :55432, :9090 and :3001.
- A G4 admin grants roles. Locally this is done in Adminer on :8081, or with the `grantRole` command in their README.

## 3. Where our code stands (2026-12-12, `main` at `1c94e5a`)

| Area | Today | Against G4 |
|---|---|---|
| JWT checks (`packages/auth/src/verifier.ts`) | RS256, `aud=dcn-event-platform`, roles parsed from a comma string or an array, JWKS URL = `jwksUrlFor(JWT_ISSUER)` | OK on AWS. **Breaks locally:** the issuer is `http://localhost:8080`, but from inside a container the JWKS lives at a different host (`host.docker.internal:8080`). |
| Topology (`services/event-service/src/adapters/messaging/topology.ts`) | `assertExchange` on `events`, `places` and `event-service.dlx` (fanout); queues `event-service.booking-cancelled` and `.dlq` | **Broken.** `g2-events` may not configure `places` or `event-service.dlx`. The channel closes, `RabbitConnection` retries forever, and nothing is published or consumed. |
| Connection (`rabbit-connection.ts`) | Connects in the background with doubling backoff (1 s to 30 s); readiness reports the broker | OK. Matches "keep working, retry in background". |
| Publisher (`rabbit-publisher.ts`) | Confirm channel, `persistent: true`, 5 s confirm timeout; the outbox retries on nack | OK. A `reject-publish` nack is retried. |
| Consumer (`booking-cancelled-consumer.ts`) | Invalid message: dead-lettered at once. Handler failure: requeued once, then dead-lettered. Idempotent by message id. | OK once the queue and DLX names change. |
| Local broker (`docker-compose.yml` → `broker`) | `rabbitmq:3.13-management-alpine`, `guest`, no definitions | Too permissive: it hid the problem above. |
| Test broker (`test/support/postgres.ts`) | `rabbitmq:4-alpine` started with testcontainers, `guest` | Same problem, and the wrong major version. |
| Mocks (`mocks/src/booking-cancelled-publisher.ts`) | Connects as `guest`, `assertExchange('places')` | Should act as G5: user `g5-places`, `checkExchange`. |
| One base URL | Promoter on :3001, event API on :3002, no proxy | **Missing.** The Gateway can only target one URL. |
| Message envelope | `{messageId, type, occurredAt, schemaVersion, payload}` | The guide suggests `{eventId, type, version, occurredAt, source, data}`. **Decision: keep ours** (see §5). |

## 4. Goals, non-goals, anti-goals

**Goals**
1. The event service publishes on `events` and consumes `BookingCancelled` from `places` on a broker with **G4's exact users and permissions**, both locally and on AWS. Only the URL and the password change.
2. Our local `docker compose up` (rubric I5) and our integration tests run against a broker loaded with G4's definitions, so any breach of G4's rules fails locally and in CI.
3. One G2 base URL serves `/events*`, `/me*` and `/promoters*`, so G4's `G2_URL` / `g2Url` can point at it.
4. Tokens from G4's local Gateway are accepted by our services running in Compose.
5. A documented manual check proves the path end to end against G4's local platform: login at G4, a call through G4's Gateway to our service, our publish on G4's broker, and our consume from it.

**Non-goals** (later specs or other issues)
- A compose that other groups include (work 2), `g2-` service prefixes, publishing images to GHCR.
- A cross-group compose and the message to G4 (work 3).
- Public deployment (#37).
- New endpoints.
- Changing the message envelope.

**Anti-goals** (they would make this a failure even if it works)
- Our services crash or stop serving HTTP when the broker is down or refuses us.
- `docker compose up` on a fresh clone stops working without G4's platform (I5 must stay self-contained).
- The internal listener (:3003, trusts `X-Service-Name`) becomes reachable through the proxy.
- Real secrets end up in the repo. The G4 local passwords are public defaults from their README and are acceptable.

## 5. Approaches considered

**Message envelope**
- **A. Keep ours (chosen by the user).** G4 only operates the broker and does not consume our messages. The guide itself says events are "not yet agreed". Groups 1, 3 and 5 already agreed to our envelope. We send G4 our envelope and a sample in the work 3 file.
- B. Adopt G4's envelope. This would touch contracts, mappers, the consumer, the mocks and the tests, and would mean renegotiating with three groups four days before the demo. Rejected.

**How to make local and test brokers match G4**
- **A. Vendor G4's `definitions.json` and `rabbitmq.conf` into our repo (chosen).** Our compose broker and the testcontainers broker load them. The setup is self-contained, and CI catches permission problems.
- B. Run G4's compose for local development. This breaks I5 (one `docker compose up` of our subsystem). It also needs their images built, which fails on the user's machine (Avast HTTPS scanning).
- C. Keep `guest` and only change names. Nothing would enforce G4's rules, which is how the current bug went unnoticed.

**Who declares our own `events` exchange**
- **A. `checkExchange` for every exchange (chosen).** G4's rule is "exchanges already exist", even though `g2-events` has configure on `events`.
- B. `assertExchange('events')`. This is allowed by the permissions, but it goes against the written rule and would fail if G4 ever changed the exchange's arguments.

**Single base URL**
- **A. A small reverse proxy service in our compose (chosen).**
- B. Ask G4 for two targets. That needs a CDK change on their side, and their routing table is keyed by group. Rejected.

## 6. Design

### 6.1 Broker topology (event service)

- `TOPOLOGY` becomes:
  - `publishExchange: 'events'`
  - `placesExchange: 'places'`
  - `deadLetterExchange: 'g2.dlx'`
  - `bookingCancelledQueue: 'g2.event-service.booking-cancelled'`
  - `bookingCancelledDlq: 'g2.event-service.booking-cancelled.dlq'`
- `Topology.assert`:
  - `checkExchange` on `events`, `places` and `g2.dlx`. None are declared.
  - `assertQueue(dlq, { durable: true })`, then `bindQueue(dlq, 'g2.dlx', <queue name>)`.
  - `assertQueue(queue, { durable: true, arguments: { 'x-dead-letter-exchange': 'g2.dlx', 'x-dead-letter-routing-key': <queue name> } })`, then `bindQueue(queue, 'places', 'BookingCancelled')`.
- A failing `checkExchange` (404) closes the channel. That already flows into `RabbitConnection`'s retry with backoff. The failure must be logged once per attempt with the exchange name, so that "broker up but exchange missing" can be told apart from "broker down". The builder decides how to word the log line.
- **Queue migration:** the old `event-service.*` queues are left on old local brokers. This is harmless. The README notes `docker compose down -v` for a clean broker.
- Prefix and DLX name are constants next to `TOPOLOGY`, not env vars: they are fixed by G4 for both environments.

### 6.2 Broker definitions (local compose and tests)

- Vendor G4's `local-broker/definitions.json` and `rabbitmq.conf` into `deploy/rabbitmq/` **unchanged**:
  - all groups' users stay in, so `g5-places` is there for the mocks;
  - a header comment or a README line records the source commit (`be9aaf0`) and that it must be re-synced when G4 changes it.
  - JSON has no comments, so the provenance goes in `deploy/rabbitmq/README.md`.
- Compose `broker`:
  - mounts both files the way G4 does (`/etc/rabbitmq/conf.d/` + `/etc/rabbitmq/dcn-definitions.json`);
  - stays on `rabbitmq:3.13-management-alpine`;
  - keeps ports 5672 and 15672.
  - The management UI login becomes `dcn_admin` / `local-dev-password`.
- Defaults for `BROKER_URL`:
  - the event service (`event-api`, `event-worker`): `amqp://g2-events:local-g2-events-password@broker:5672`;
  - the mocks get **their own** variable, `MOCK_BROKER_URL`, with default `amqp://g5-places:local-g5-places-password@broker:5672`.
  - Update `.env.example` to match.
- Tests (`services/event-service/test/support/postgres.ts`):
  - the broker container switches to `rabbitmq:3.13-alpine` and loads the same two files. Testcontainers copies files into the container, so no image needs building.
  - Tests connect as `g2-events` for the service.
  - Wherever a test plays G5 (publishing `BookingCancelled` into `places`), it connects as `g5-places`.
  - Tests that need admin actions use `dcn_admin`.
- Must stay true: `TEST_BROKER_URL` still overrides the container. With an external broker, the tests assume G4-like definitions are loaded there.

### 6.3 Mocks

- `AmqpCancellationPublisher` uses `checkExchange('places')` instead of `assertExchange`, and reads `MOCK_BROKER_URL`. It still falls back to no broker when the variable is unset, as today.
- Nothing else in the mocks changes.
- The mocks still issue local tokens (`POST /users/token`) for `docker compose up` without G4.

### 6.4 Token issuer and JWKS

- New **optional** env var `JWT_JWKS_URL` on the event service:
  - when set, the verifier fetches keys from it;
  - when unset, it falls back to `jwksUrlFor(JWT_ISSUER)` (today's behaviour).
  - `iss` is always checked against `JWT_ISSUER`.
- Plumbing: `@group2/auth` `JwtVerifierOptions` gets an optional `jwksUrl`. `config.ts` validates `JWT_JWKS_URL` as an optional URL, treating an empty value as unset, like `OTEL_EXPORTER_OTLP_ENDPOINT`.
- **Promoter service (decided 2026-12-12).** Daniel's `PromoterBranch` already verifies tokens with `createJwtVerifier({ issuer: config.JWT_ISSUER })`.
  - We add `jwksUrl` to `@group2/auth`; the change is additive.
  - We set `JWT_JWKS_URL` in `promoter-api`'s compose environment.
  - Daniel passes `jwksUrl: config.JWT_JWKS_URL` himself. He has been told.
  - This branch merges first, and Daniel rebases.
  - Until his change lands, the G4-local check covers only the `/events` routes.
- Values:

| Mode | `JWT_ISSUER` | `JWT_JWKS_URL` |
|---|---|---|
| Our compose, with mocks (default) | `http://mocks:4000/users` | unset |
| Against G4's local platform | `http://localhost:8080` | `http://host.docker.internal:8080/.well-known/jwks.json` |
| AWS | the Gateway URL | unset |

- Each value goes in `.env.example` as a commented line.

### 6.5 Single base URL: reverse proxy

- New compose service `edge`, `nginx:alpine` (the builder may pick Caddy if it is simpler). It publishes `${EDGE_PORT:-8000}`. 8000 is chosen because 8080 is G4's Gateway and 3000/3001 are taken.
- Routes (prefix match, path and query forwarded unchanged, `Authorization` passed through):

| Path | Goes to |
|---|---|
| `/events`, `/events/*` | `event-api:3002` |
| `/me`, `/me/*` | `event-api:3002` |
| `/promoters`, `/promoters/*` | `promoter-api:3001` |
| anything else | 404 |

- Health endpoints are **not** proxied (`/health/*`, `/metrics`).
- The proxy never points at an internal listener: not 3003 (event service), and not 3004 (the promoter service's internal port on Daniel's `PromoterBranch`).
- Hop headers: pass `Host`, add `X-Forwarded-For` and `X-Forwarded-Proto`. Nothing in our services depends on them.
- Timeouts: proxy read timeout ≥ the longest service-side call chain. The builder chooses the number and keeps it under the Gateway's 30 s integration limit.
- The direct ports 3001 and 3002 stay published for local debugging. Only `edge` is meant for G4.
- The config lives in `deploy/edge/nginx.conf`.

### 6.6 Manual end-to-end check against G4's local platform

This is documented in `docs/integration/group4-local.md`; no new compose file is added (that is work 2).

1. Start G4's platform with `G2_URL=http://host.docker.internal:8000`.
2. Start ours without our broker and point it at G4's:
   - `BROKER_URL=amqp://g2-events:local-g2-events-password@host.docker.internal:5672`;
   - `JWT_ISSUER` and `JWT_JWKS_URL` as in §6.4;
   - `docker compose up` with our `broker` service scaled to 0, or with the ports moved. The exact command is the builder's call. It is the one place where ports 5672 and 15672 collide.
3. Register and log in at `localhost:8080/users/...`. Give the account `promoter` once G4 adds it; until then, edit the role in Adminer at `:8081`.
4. Through `localhost:8080`, call the routes that exist on `main`: `GET /events/:eventId/places` and `PUT /events/:eventId/place`.
   - Without a token, G4's Gateway answers 401 itself.
   - With a token that lacks the role, our service answers 403 `application/problem+json`. That proves the request crossed `edge`.
   - With the right token, the call succeeds for an event seeded with `scripts/seed-draft.ts`.
   - The public `GET /events` and the create and publish routes do not exist yet (#6, #11, #15). Add them to this check when they land.
5. Trigger a publish with a successful `PUT /events/:eventId/place`, which writes to the outbox, or with the Event Ends job. See the message on `events` in G4's management UI.
6. Publish a `BookingCancelled` on `places` as `g5-places` (from the UI or a script). See our worker consume it. A malformed one must land in `g2.event-service.booking-cancelled.dlq`.

Expect this to fail on the user's machine while Avast HTTPS scanning is on, because G4's images build from npm. Run it on a teammate's machine, or after turning Avast scanning off. CI does not run this check.

### 6.7 Docs and report

- README: the `edge` URL, the new broker login, `down -v` after upgrading, and the link to `docs/integration/group4-local.md`.
- ADR 0008 (idempotent consumer and DLQ): add a dated "Update" note covering the new queue and DLX names, the `direct` DLX and the dead-letter routing key. No new ADR: this follows G4's rules and was not a choice with alternatives on our side.
- Design doc's open-questions table: record the envelope decision and the `promoter` role agreement.
- Issue #48: tick what this delivers. Leave the work 2 and work 3 items open.

## 7. Testing

- **Unit:** `config.ts` accepts or rejects `JWT_JWKS_URL`. The verifier uses `jwksUrl` when given, and the issuer-derived URL otherwise.
- **Integration, broker** (testcontainers with G4 definitions):
  - the topology is created as `g2-events` without `ACCESS_REFUSED`;
  - `checkQueue` passes on both `g2.` queues;
  - a `BookingCancelled` published as `g5-places` is consumed;
  - an invalid message ends up in the `.dlq` through `g2.dlx` with the right routing key;
  - an outbox message is published on `events` and received by a test queue bound as `g2-events`.
  - Existing tests are updated to the new names (most use the `TOPOLOGY` constants already). `rabbit.test.ts` has hard-coded `event-service.*` strings.
- **Negative test:** connecting as `g2-events` and asserting `places` must fail, which proves the definitions are really enforced. If it is cheap, also assert that the service with a deliberately wrong exchange name keeps serving HTTP and reports broker not ready.
- **Proxy:** a compose-level smoke step, in an existing script or a small new one. It uses only routes that exist on `main`; *(my call)* it proves the routing by who answers, not by a 200. Through `edge`:
  - `GET /events/<id>/places` without a token gives the event service's 401 `application/problem+json`;
  - any `/promoters/...` request gets an answer from the promoter service, whatever its status. A 502 from the proxy is the only failure;
  - `/health/live` gives 404.
  - Whether this runs in CI is the builder's call. CI already builds the images.
- CI must stay green: lint, typecheck, unit and integration tests, OpenAPI drift check, and gitleaks. If gitleaks flags the vendored local passwords, allowlist that file with a comment saying they are G4's public local defaults.

## 8. Constraints

- Deadline: the demo is on 2026-12-16, so merge by 2026-12-14 to leave time for work 2 and work 3.
- Do not touch the promoter service's code (it is Daniel's). The proxy only routes to it.
- Environment-specific values are env vars only, never code (course rule).
- RabbitMQ stays on 3.13 everywhere, to match Amazon MQ.
- Working mode: Sonnet subagents implement task by task, Opus reviews the whole branch at the end, and Claude merges when CI is green.

## 9. Left to the builder

- The log wording for a failed `checkExchange`.
- nginx or Caddy, and the timeout value.
- The exact command to run ours against G4's broker (§6.6 step 2).
- Whether the proxy smoke runs in CI.
- File layout inside `deploy/`, if something better fits the repo.
