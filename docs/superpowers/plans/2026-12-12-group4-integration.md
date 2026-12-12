# Group 4 Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the event service (and the shared auth package the promoter service uses) work against Group 4's Gateway, tokens and shared RabbitMQ broker. G4's broker rules are enforced locally and in CI, and both services sit behind one base URL.

**Architecture:**
- The broker topology stops declaring exchanges. It uses `g2.`-prefixed queues and G4's `g2.dlx`.
- Our compose broker and our testcontainers broker load a vendored copy of G4's `definitions.json`, so they have G4's exact users and permissions.
- An optional `JWT_JWKS_URL` decouples the key address from the token issuer.
- An nginx `edge` service gives one base URL for `/events`, `/me` and `/promoters`.

**Tech Stack:** Node 22 / TypeScript, amqplib, jose, zod, vitest + testcontainers, Docker Compose, RabbitMQ 3.13, nginx.

**Spec:** `docs/superpowers/specs/2026-12-12-group4-integration-design.md`. Read it before starting any task. Section numbers (§) below refer to it.

## Global Constraints

- **Don't edit the promoter service's code** (`services/promoter-service/**`, Daniel's). Compose env vars for `promoter-api` are allowed.
- Do not stage `services/promoter-service/package.json`: it has an unrelated local change. Always commit by explicit path.
- **RabbitMQ is 3.13 everywhere:**
  - compose: `rabbitmq:3.13-management-alpine`;
  - tests: `rabbitmq:3.13-alpine`.
- **Broker names, verbatim:**
  - exchanges: `events`, `places`, `g2.dlx` (direct);
  - queue: `g2.event-service.booking-cancelled`;
  - DLQ: `g2.event-service.booking-cancelled.dlq`;
  - binding: `places` → queue, key `BookingCancelled`.
- **Broker users (G4 local defaults, public):**
  - `g2-events` / `local-g2-events-password`;
  - `g5-places` / `local-g5-places-password`;
  - `dcn_admin` / `local-dev-password`.
- **Never `assertExchange`**, in service code or mocks. Use `checkExchange`.
- Any queue a test declares while connected as `g2-events` must start with `g2.test.`.
- Environment-specific values come only from env vars. Every new var gets a line in `.env.example`.
- The proxy never forwards to port 3003 or 3004, nor to `/health/*` or `/metrics`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Full check before each commit: `npm run typecheck && npm run lint && npm run test -w services/event-service` (plus the workspace you touched). Docker must be running for the integration tests.

## Review Focus

1. **Broker up but an exchange is missing.** On AWS, `places` may not exist yet. The service must keep serving HTTP, report broker not ready, and log the missing exchange name on every attempt. The test is in Task 2.
2. **Wrong broker password** (production secret mistyped). The service must not crash: it retries in the background and reports not ready. The test is in Task 2.
3. **`JWT_JWKS_URL=""`** (left empty in `.env`) is treated as unset, not as an invalid URL. The test is in Task 1.
4. **Prefix boundaries in the proxy.** `/eventsfoo`, `/meow` and `/promotersX` must give 404, not reach a service. `/events` without a trailing slash must route. Checked by the smoke script in Task 4.
5. **Query string and `Authorization` pass through the proxy unchanged**, e.g. `GET /events/<id>/places?x=1` with a bearer token. Checked by the smoke script in Task 4.

---

### Task 1: Optional JWKS URL (`@group2/auth` + event-service config)

**Files:**
- Modify: `packages/auth/src/verifier.ts`
- Modify: `services/event-service/src/config.ts`
- Modify: `services/event-service/src/main/api.ts:93`
- Modify: `docker-compose.yml` (env of `event-api`, which `event-worker` inherits through `*event-env`, and of `promoter-api`)
- Modify: `.env.example`
- Test: `packages/auth/test/verifier.test.ts`, `services/event-service/test/unit/config.test.ts`

**Interfaces:**
- Produces:
  - `JwtVerifierOptions.jwksUrl?: string`. When set, the keys come from it. Otherwise they come from `jwksUrlFor(issuer)`. An explicit `keys` option still wins over both.
  - `Config.JWT_JWKS_URL: string | undefined`.

- [ ] **Step 1: Write the failing tests**
  - `verifier.test.ts` → `it('fetches keys from jwksUrl when given, while still checking iss against issuer')`:
    - start a `node:http` server on port 0 that serves the test JWKS (from `createTestIssuer` in `src/testing.ts`) at `/keys.json`;
    - build `createJwtVerifier({ issuer: 'http://localhost:8080', jwksUrl: 'http://127.0.0.1:<port>/keys.json' })`;
    - a token signed with `issuer: 'http://localhost:8080'` verifies, and `sub` is returned;
    - a token with `issuer: 'http://other'` rejects with `InvalidTokenError` reason `'wrong-issuer'`.
  - `config.test.ts`:
    - `it('JWT_JWKS_URL is optional; empty counts as unset')`: base env → `undefined`; `''` → `undefined`; `'http://host.docker.internal:8080/.well-known/jwks.json'` → that string;
    - `it('rejects a JWT_JWKS_URL that is not a URL')`: `'nope'` → `loadConfig` throws, and the message contains `JWT_JWKS_URL`.

- [ ] **Step 2: Run the tests and confirm they fail**
  - Run: `npm run test -w packages/auth -- verifier` and `npm run test -w services/event-service -- config`
  - Expected: FAIL. `jwksUrl` is ignored, so the server is never hit and the issuer's JWKS fetch fails with `keys-unavailable`. `JWT_JWKS_URL` is not in the schema.

- [ ] **Step 3: Implement**
  - In `createJwtVerifier`: `options.keys ?? createRemoteJWKSet(new URL(options.jwksUrl ?? jwksUrlFor(issuer)))`. Document `jwksUrl` in the options interface: "for when the issuer's host is not reachable from here, e.g. G4's local Gateway from inside Docker".
  - In `config.ts`: `JWT_JWKS_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional())`, with the same comment style as `OTEL_EXPORTER_OTLP_ENDPOINT`.
  - In `api.ts`: `createJwtVerifier({ issuer: config.JWT_ISSUER, jwksUrl: config.JWT_JWKS_URL })`.
  - Compose: add `JWT_JWKS_URL: ${JWT_JWKS_URL:-}` to `event-api`'s env (inherited by the worker). Add `JWT_ISSUER: ${JWT_ISSUER:-http://mocks:4000/users}` and `JWT_JWKS_URL: ${JWT_JWKS_URL:-}` to `promoter-api`.
  - `.env.example`: add the table from spec §6.4 as comments under the tokens section, plus `# JWT_JWKS_URL=`.

- [ ] **Step 4: Run the tests and confirm they pass**
  - Run the same commands as Step 2, then `npm run typecheck`.
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - Path-scoped commit of the files above.
  - Message: `feat(auth): optional JWT_JWKS_URL for issuers not reachable from the container (#48)`

---

### Task 2: G4 broker definitions in tests + topology that follows G4's rules

**Files:**
- Create:
  - `deploy/rabbitmq/definitions.json`
  - `deploy/rabbitmq/rabbitmq.conf`
  - `deploy/rabbitmq/README.md`
- Modify:
  - `services/event-service/src/adapters/messaging/topology.ts`
  - `services/event-service/src/adapters/messaging/rabbit-connection.ts` (only the failure log, if needed)
  - `services/event-service/test/support/postgres.ts` (the broker part)
- Test:
  - `services/event-service/test/integration/messaging/rabbit.test.ts`
  - `services/event-service/test/integration/messaging/booking-cancelled-consumer.test.ts`
  - plus any other test that uses `inject('brokerUrl')` (grep for it)

**Interfaces:**
- Produces:
  - `TOPOLOGY = { publishExchange: 'events', placesExchange: 'places', deadLetterExchange: 'g2.dlx', bookingCancelledQueue: 'g2.event-service.booking-cancelled', bookingCancelledDlq: 'g2.event-service.booking-cancelled.dlq' }`, same keys as today;
  - Vitest provided context: `brokerUrl` (as `g2-events`), `brokerG5Url` (as `g5-places`) and `brokerAdminUrl` (as `dcn_admin`). All three are `''` when `SKIP_DB_TESTS=1`;
  - the files under `deploy/rabbitmq/`, which Task 3 mounts in compose.

- [ ] **Step 1: Vendor G4's files, byte for byte**
  - Run: `gh api "repos/FEUP-DevOps-26-27/group4/contents/dcn_architecture/local-broker/definitions.json?ref=be9aaf0" -H "Accept: application/vnd.github.raw" > deploy/rabbitmq/definitions.json`
  - Do the same for `rabbitmq.conf`.
  - Check `rabbitmq.conf` contains `load_definitions = /etc/rabbitmq/dcn-definitions.json`.
  - `README.md` (short):
    - source repo, path and commit `be9aaf0`;
    - "copy of Group 4's shared broker setup; re-sync when they change it; do not edit by hand";
    - the three logins we use;
    - "after upgrading from the old `guest` broker run `docker compose down -v`".

- [ ] **Step 2: Load the definitions in the test broker**
  - In `startBroker()`: `new RabbitMQContainer('rabbitmq:3.13-alpine')`, then `.withCopyFilesToContainer` with:
    - `definitions.json` → `/etc/rabbitmq/dcn-definitions.json`;
    - `rabbitmq.conf` → `/etc/rabbitmq/conf.d/20-dcn.conf`.
  - Resolve the paths from the repo root relative to this file.
  - `guest` no longer exists, so build the URLs from `getHost()` and `getMappedPort(5672)` instead of `getAmqpUrl()`.
  - When `TEST_BROKER_URL` is set, it is the `g2-events` URL. Derive the G5 and admin URLs by swapping the credentials (`new URL(...)`, set `username`/`password`).
  - Provide the three URLs and declare them in `ProvidedContext`.

- [ ] **Step 3: Update the tests to G4's rules and the new names**
  The tests should fail until Step 5.
  - `rabbit.test.ts`:
    - `'asserts the topology'` → rename to `'creates its queues on a broker with G4 permissions'`. Check `g2.event-service.booking-cancelled` and `.dlq` with `checkQueue`. Check `g2.dlx` with `checkExchange`.
    - Every test queue declared as `g2-events` is renamed to `g2.test.<something>`.
  - New `it('cannot declare other groups\' exchanges as g2-events')`:
    - connect raw with `brokerUrl`;
    - `channel.assertExchange('places', 'topic', { durable: true })` rejects, and the error message contains `ACCESS_REFUSED`.
    - This proves the definitions are loaded.
  - New `it('keeps retrying, without throwing, when an exchange is missing')` (Review Focus 1):
    - `RabbitConnection` with `TOPOLOGY` temporarily pointing `placesExchange` at `'g2.missing'`. The builder may add a narrow test seam: an optional topology argument to `Topology.assert` or `RabbitConnection`. Keep production defaults unchanged.
    - After 1 s, `isConnected()` is `false`, and the logger was called with a message containing `g2.missing`. Use a spy logger.
  - New `it('keeps retrying when the password is wrong')` (Review Focus 2):
    - `brokerUrl` with the password replaced → `start()` does not throw, and after 1 s `isConnected()` is `false`.
  - `booking-cancelled-consumer.test.ts`:
    - the raw `channel` used by `send` connects with `brokerG5Url`;
    - add an admin connection (`brokerAdminUrl`) for `purgeQueue` and for `count`;
    - the existing assertions stay unchanged, because they already use the `TOPOLOGY` names;
    - add `it('dead-letters through g2.dlx with the queue name as routing key')`: send invalid JSON, wait until the DLQ count is 1, then `get` the message from the DLQ as admin and assert `msg.fields.exchange === 'g2.dlx'` and `msg.fields.routingKey === 'g2.event-service.booking-cancelled'`.

- [ ] **Step 4: Run them and confirm they fail**
  - Run: `npm run test -w services/event-service -- messaging`
  - Expected: FAIL with `ACCESS_REFUSED` from `Topology.assert` (`assertExchange('places')`).

- [ ] **Step 5: Implement the topology**
  Follow spec §6.1:
  - `checkExchange` on `events`, `places` and `g2.dlx`;
  - `assertQueue(dlq, { durable: true })`, then `bindQueue(dlq, 'g2.dlx', queueName)`;
  - `assertQueue(queue, { durable: true, arguments: { 'x-dead-letter-exchange': 'g2.dlx', 'x-dead-letter-routing-key': queueName } })`, then `bindQueue(queue, 'places', 'BookingCancelled')`.
  - Before each `checkExchange`, remember the name, so that a 404 is rethrown or logged as `exchange "<name>" missing on broker`. The existing `'broker connection attempt failed'` warn log must carry it.
  - Update the class doc comment: it no longer declares exchanges.

- [ ] **Step 6: Run everything and confirm it passes**
  - Run: `npm run test -w services/event-service`
  - Expected: all pass, including the outbox relay tests that publish to `events`.

- [ ] **Step 7: Commit**
  - Message: `feat(event-service): follow Group 4's broker rules (g2. queues, g2.dlx, no exchange declares) (#48)`

---

### Task 3: Compose broker with G4 definitions, and mocks acting as G5

**Files:**
- Modify:
  - `docker-compose.yml` (`broker`, `BROKER_URL` defaults, `mocks`)
  - `.env.example`
  - `mocks/src/booking-cancelled-publisher.ts`
  - `mocks/src/main.ts`
  - `mocks/README.md` (its "Cancel a booking" section names `BROKER_URL`, which becomes `MOCK_BROKER_URL`)
- Test: `mocks/test/` (add a broker-free unit test only if the publisher logic changes beyond the one call)

**Interfaces:**
- Consumes: `deploy/rabbitmq/*` (Task 2).
- Produces: the env var `MOCK_BROKER_URL` (the mocks' broker connection, as `g5-places`).

- [ ] **Step 1: Change the compose `broker` service**
  - Mount `./deploy/rabbitmq/definitions.json:/etc/rabbitmq/dcn-definitions.json:ro` and `./deploy/rabbitmq/rabbitmq.conf:/etc/rabbitmq/conf.d/20-dcn.conf:ro`.
  - Update the comment: "copy of Group 4's broker: same users, permissions, exchanges; UI login dcn_admin / local-dev-password".

- [ ] **Step 2: Change the broker URLs**
  - `event-api`/`event-worker`: `BROKER_URL: ${BROKER_URL:-amqp://g2-events:local-g2-events-password@broker:5672}`.
  - `mocks`: `MOCK_BROKER_URL: ${MOCK_BROKER_URL:-amqp://g5-places:local-g5-places-password@broker:5672}`, replacing its `BROKER_URL`.
  - `.env.example`: both lines. Replace the "RabbitMQ until Group 4 decides, Q1" comment with "Group 4's broker. Local: the compose copy (users from deploy/rabbitmq). AWS: amqps://g2-events:<secret>@<address>:5671".

- [ ] **Step 3: Change the mocks**
  - `main.ts` reads `MOCK_BROKER_URL` instead of `BROKER_URL`.
  - The publisher's `connectOnce` calls `channel.checkExchange(EXCHANGE)` instead of `assertExchange`.
  - Update the class comment to "as Group 5 would, with its broker user".

- [ ] **Step 4: Verify end to end in compose**
  - Run: `docker compose down -v && docker compose up -d --build broker event-db event-migrate mocks event-worker`. If local image builds fail because of Avast, reuse existing images, or verify in CI and say so.
  - Then:
    - `docker compose exec broker rabbitmqctl list_queues name` lists `g2.event-service.booking-cancelled` and `.dlq`;
    - `docker compose ps event-worker` shows healthy;
    - trigger the mocks' cancellation publish the way `mocks/README.md` documents. The worker log shows the BookingCancelled consumed, or `unknown-booking` for a random booking.
  - Run `npm run test -w mocks` and confirm it passes.

- [ ] **Step 5: Commit**
  - Message: `feat(compose): local broker is a copy of Group 4's; mocks publish as g5-places (#48)`

---

### Task 4: `edge` reverse proxy (one base URL)

**Files:**
- Create:
  - `deploy/edge/nginx.conf`
  - `deploy/edge/smoke.sh` (executable)
- Modify:
  - `docker-compose.yml`
  - `.env.example` (`EDGE_PORT=8000`)

**Interfaces:**
- Produces: the compose service `edge` on `${EDGE_PORT:-8000}`, the base URL G4's `G2_URL` points at.

- [ ] **Step 1: Write the smoke script (it fails while `edge` doesn't exist)**
  - `deploy/edge/smoke.sh`: `EDGE=${EDGE:-http://localhost:8000}`. It uses `set -u` and a `check <description> <expected> <actual>` helper. It exits 1 on any mismatch.
  - Assertions:
    - `GET $EDGE/events/00000000-0000-4000-8000-000000000000/places?x=1` with no token → status 401, `Content-Type` contains `application/problem+json`. This shows the event service answered.
    - The same request with `Authorization: Bearer <token>`, using a token from `POST $MOCKS/users/token` as in `services/event-service/scripts/smoke-booking.sh`, with role `promoter` → status is not 401 and not 502. This shows `Authorization` passed through (Review Focus 5).
    - `GET $EDGE/promoters/00000000-0000-4000-8000-000000000000` → status is not 502 and not 404-from-nginx. Detect nginx's own 404 by its `Server: nginx` header together with an HTML body. Any answer from promoter-api passes.
    - `GET $EDGE/events` → not 502 (routes without a trailing slash).
    - `GET $EDGE/health/live`, `$EDGE/metrics`, `$EDGE/eventsfoo`, `$EDGE/meow` and `$EDGE/promotersX` → 404 each (Review Focus 4).
  - Run it with `docker compose up -d`. Expected: FAIL (connection refused on :8000).

- [ ] **Step 2: Write `nginx.conf` and add the `edge` service**
  - Use exact-or-slash locations per prefix, e.g. `location = /events` and `location /events/`. Do the same for `/me` and `/promoters`. Every other path, including `/health` and `/metrics`, returns 404.
  - `proxy_pass` targets have **no URI part** (`http://event-api:3002`), so the path and query are forwarded unchanged.
  - Pass `Host`. Set `X-Forwarded-For` and `X-Forwarded-Proto`.
  - Set `proxy_read_timeout 25s`, under the Gateway's 30 s limit.
  - Use `resolver 127.0.0.11` with variables, so nginx starts even if one upstream is down.
  - Compose service:
    - image `nginx:1.27-alpine`;
    - mount the conf to `/etc/nginx/conf.d/default.conf:ro`;
    - ports `${EDGE_PORT:-8000}:8000`;
    - `depends_on` `event-api` and `promoter-api` (`service_started`);
    - a healthcheck with `wget -qO- http://localhost:8000/events >/dev/null || exit 0`, or a simple TCP check. The builder may pick a simpler check that does not hit the services.

- [ ] **Step 3: Run the smoke and confirm it passes**
  - Run: `docker compose up -d --build edge && bash deploy/edge/smoke.sh`
  - Expected: every check is OK and the exit code is 0.
  - If the promoter check fails only because promoter-api on `main` has no routes, make that check accept any non-502 answer from upstream; don't touch the promoter service.

- [ ] **Step 4: Commit**
  - Message: `feat(compose): edge proxy, one base URL for /events, /me and /promoters (#48)`

---

### Task 5: Docs, ADR note, G4-local walkthrough, gitleaks

**Files:**
- Create: `docs/integration/group4-local.md`
- Modify:
  - `README.md`
  - `services/event-service/README.md` (queue names, if mentioned)
  - `docs/adr/0008-idempotent-consumer-and-dead-letter-queue.md`
  - `docs/2026-11-28-codebase-organization-design.md` or `docs/2026-12-05-infrastructure-design.md`, whichever holds the open-questions table (Q1–Q15)
- Maybe create: `.gitleaks.toml`

- [ ] **Step 1: Write `docs/integration/group4-local.md`**
  - Follow spec §6.6 steps 1–6, using the routes that exist (§6.6 as amended).
  - Include the exact commands. For "ours without our broker", run ours with `docker compose up -d --scale broker=0`, or with a documented `docker-compose.override.yml` snippet that removes `broker` from `depends_on`. Pick one and test that the command is valid with `docker compose config`.
  - Env values: `BROKER_URL=amqp://g2-events:local-g2-events-password@host.docker.internal:5672`, `JWT_ISSUER=http://localhost:8080`, `JWT_JWKS_URL=http://host.docker.internal:8080/.well-known/jwks.json`, `MOCK_BROKER_URL=amqp://g5-places:local-g5-places-password@host.docker.internal:5672`.
  - G4 side: `G2_URL=http://host.docker.internal:8000`.
  - Port clashes: G4 uses 3001 and 9090, so set `PROMOTER_PORT=3011` and `PROMETHEUS_PORT=9091`.
  - Note that the promoter routes work once Daniel passes `jwksUrl`, and that the Avast HTTPS scanning blocks G4's image builds on the user's machine.

- [ ] **Step 2: Update the README, the ADR and the design doc**
  - Root README:
    - the `edge` URL (`http://localhost:8000`) as the one entry point for G4;
    - the broker UI login `dcn_admin` / `local-dev-password`;
    - `docker compose down -v` once after upgrading;
    - a link to `docs/integration/group4-local.md`.
  - ADR 0008: append `## Update 2026-12-12` with the new queue and DLX names, the direct `g2.dlx` with the queue name as routing key, and "exchanges are owned by Group 4's broker and only checked". Do not rewrite the decision.
  - Open-questions table:
    - message envelope: keep ours (G4's suggested envelope not adopted, 2026-12-12);
    - G4 adds the `promoter` role (agreed 2026-12-12);
    - mark Q1 (which broker) as answered: G4's RabbitMQ, with their rules.

- [ ] **Step 3: Run gitleaks on the branch**
  - Run: `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact --verbose --exit-code 1`
  - Expected: no leaks.
  - If it flags `deploy/rabbitmq/definitions.json` or the compose defaults, add `.gitleaks.toml` that extends the default config and allowlists exactly those paths, with a comment "Group 4's public local-only defaults (their README)". Then re-run and confirm no leaks.

- [ ] **Step 4: Run the full check**
  - Run: `npm run format:check && npm run lint && npm run typecheck && npm run build && npm run openapi:check && npm run test`
  - Expected: all pass.

- [ ] **Step 5: Commit**
  - Message: `docs: Group 4 integration walkthrough, ADR 0008 update, open questions (#48)`
