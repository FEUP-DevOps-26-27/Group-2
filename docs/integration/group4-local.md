# Run our subsystem against Group 4's local platform

This is a manual check. It proves that our event service works with Group 4's Gateway, tokens and shared RabbitMQ broker. CI does not run it.

You run two compose projects side by side:

- Group 4's platform (Gateway, Users, RabbitMQ, ...), from their repo.
- Ours, without our own broker. Ours uses theirs.

Our `edge` service (nginx) is the one URL Group 4's Gateway forwards to: `/events`, `/me` and `/promoters`.

## Prerequisites

- Docker with Compose.
- Both repos cloned: ours, and `FEUP-DevOps-26-27/group4`.
- Free host ports. Group 4 uses 8080, 8081, 8082, 5672, 15672, 55432, 9090, 3001. Ours uses 3000, 3002, 4000, 8000 and more. Three clash, so we move ours (see step 2).
- Group 4's images build from npm. Antivirus HTTPS scanning (for example Avast) can break that build. If it does, turn the scanning off or run this on another machine.

## 1. Start Group 4's platform

Their README has the section "Other groups: run our platform on your machine". In their repo root:

bash:

```sh
G2_URL=http://host.docker.internal:8000 docker compose up -d --build
```

PowerShell:

```powershell
$env:G2_URL="http://host.docker.internal:8000"; docker compose up -d --build
```

`G2_URL` is where their Gateway forwards our routes. It must match our `EDGE_PORT` (8000 by default). If 8000 is taken on your machine, pick another port, set `EDGE_PORT` in step 2 and use the same port here.

What you get:

| What                           | Where                                          |
| ------------------------------ | ---------------------------------------------- |
| Gateway                        | http://localhost:8080                          |
| Users lookup                   | http://localhost:8082                          |
| RabbitMQ (AMQP)                | localhost:5672                                 |
| RabbitMQ UI                    | http://localhost:15672 (dcn_admin / local-dev-password) |
| Adminer                        | http://localhost:8081                          |
| Prometheus / Grafana           | http://localhost:9090 / http://localhost:3001  |

Tokens from this Gateway have `iss` equal to `http://localhost:8080`. The keys are at `http://localhost:8080/.well-known/jwks.json`.

## 2. Start ours, without our broker

Our broker would collide with theirs on ports 5672 and 15672. Skip it with `--scale broker=0`. Compose then creates every service except `broker`.

Set these values (in `.env`, or in the shell as below):

| Variable           | Value                                                                       | Why                                                              |
| ------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `BROKER_URL`       | `amqp://g2-events:local-g2-events-password@host.docker.internal:5672`       | the event service uses Group 4's broker                          |
| `MOCK_BROKER_URL`  | `amqp://g5-places:local-g5-places-password@host.docker.internal:5672`       | the mocks play Group 5 on the same broker                        |
| `JWT_ISSUER`       | `http://localhost:8080`                                                     | the `iss` of Group 4's tokens                                    |
| `JWT_JWKS_URL`     | `http://host.docker.internal:8080/.well-known/jwks.json`                    | the containers cannot reach `localhost:8080`                     |
| `PROMOTER_PORT`    | `3011`                                                                      | Group 4's Grafana uses 3001                                      |
| `PROMETHEUS_PORT`  | `9091`                                                                      | Group 4's Prometheus uses 9090                                   |
| `NODE_ENV`         | `production`                                                                | the promoter service crashes in a container with `development` (see below) |

bash:

```sh
export BROKER_URL=amqp://g2-events:local-g2-events-password@host.docker.internal:5672
export MOCK_BROKER_URL=amqp://g5-places:local-g5-places-password@host.docker.internal:5672
export JWT_ISSUER=http://localhost:8080
export JWT_JWKS_URL=http://host.docker.internal:8080/.well-known/jwks.json
export PROMOTER_PORT=3011 PROMETHEUS_PORT=9091 NODE_ENV=production
docker compose up -d --build --scale broker=0
```

PowerShell:

```powershell
$env:BROKER_URL="amqp://g2-events:local-g2-events-password@host.docker.internal:5672"
$env:MOCK_BROKER_URL="amqp://g5-places:local-g5-places-password@host.docker.internal:5672"
$env:JWT_ISSUER="http://localhost:8080"
$env:JWT_JWKS_URL="http://host.docker.internal:8080/.well-known/jwks.json"
$env:PROMOTER_PORT="3011"; $env:PROMETHEUS_PORT="9091"; $env:NODE_ENV="production"
docker compose up -d --build --scale broker=0
```

Notes:

- Always run `up --build` without a service list. `event-worker` uses the image that `event-api` builds, so building only one of them leaves a stale worker.
- Add `EDGE_PORT=<port>` if 8000 is taken, and make `G2_URL` in step 1 match.
- Add `GRAFANA_PORT` or `MOCKS_PORT` if 3000 or 4000 are taken on your machine.
- Known issue, not part of this work: `promoter-api` requires `pino-pretty`, a dev dependency that is not in the image, so it crashes when `NODE_ENV=development`. Keep `NODE_ENV=production` until that is fixed (`services/promoter-service/src/shared/logger.ts`).
- If you already ran our compose with the old `guest` broker, run `docker compose down -v` first.

Check that the broker connection works. The worker should become healthy, and `GET http://localhost:8000/health/ready` is not proxied, so look at the container instead:

```sh
docker compose ps
docker compose logs event-worker --tail 20
```

## 3. Create an account and a role

Register and log in through Group 4's Gateway:

```sh
curl -s -X POST http://localhost:8080/users/register -H 'content-type: application/json' \
  -d '{"name":"Test Promoter","email":"you@example.org","password":"a-long-password-1"}'
curl -s -X POST http://localhost:8080/users/login -H 'content-type: application/json' \
  -d '{"email":"you@example.org","password":"a-long-password-1"}'
```

The login answers `{ "access_token": "...", "token_type": "...", "expires_in": ... }`. Use `access_token` as the Bearer token below.

Roles come from Group 4's Users database. Group 4 agreed (2026-12-12) to add a `promoter` role. Until their `grantRole` knows it, set it by hand in Adminer (http://localhost:8081): system `PostgreSQL`, server `db`, user `dcn_admin`, password `local-dev-password`, database `users`. Edit your row in the `roles` column to `{client,promoter}`.

When `promoter` is supported, this works too (from their repo root):

```sh
docker compose exec users node -e "require('./src/index.js').handler({task:'grantRole',email:'you@example.org',add:['promoter']}).then(console.log)"
```

Sign in again after any role change. The roles are inside the token.

## 4. Call our routes through the Gateway

Put the token in a variable:

```sh
TOKEN=<access_token from the login>
```

Seed a DRAFT event owned by your user. Its owner must be the `sub` of your token, which is your user id. See `services/event-service/scripts/seed-draft.ts` and `services/event-service/scripts/smoke-booking.sh` for how it is called (it needs `DATABASE_URL` for the event database, port 5440 on the host by default). It prints an event id:

```sh
EVENT_ID=<id printed by seed-draft.ts>
```

Only these event routes exist today: `GET /events/:eventId/places` and `PUT /events/:eventId/place`. The create, publish and public `GET /events` routes are not built yet (#6, #11, #15). Add them here when they land.

1. No token. Group 4's Gateway answers 401 itself.

   ```sh
   curl -i http://localhost:8080/events/$EVENT_ID/places
   ```

2. A token without the right role. Our service answers 403 `application/problem+json`. That proves the request crossed `edge` and reached us. Use an account that has no `promoter` role:

   ```sh
   curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8080/events/$EVENT_ID/places
   ```

3. A token with `promoter`, for the event you seeded. The call succeeds:

   ```sh
   curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8080/events/$EVENT_ID/places
   ```

Promoter routes (`/promoters/...`) work through the Gateway only after Daniel passes `jwksUrl` for them (a one-line change on Group 4's side). Until then this walkthrough covers `/events` only.

## 5. See a message we publish

A successful `PUT /events/:eventId/place` writes to our outbox. The relay then publishes on the `events` exchange. Open the RabbitMQ UI at http://localhost:15672 (dcn_admin / local-dev-password). Find the message in a queue bound to `events`, or watch the exchange's message rate.

## 6. Send a message we consume

Publish a `BookingCancelled` on the `places` exchange as `g5-places`, with routing key `BookingCancelled`. You can do it from the UI: Exchanges, `places`, Publish message. The UI uses the admin login, so for a check that matches Group 5's permissions use a script with `g5-places`.

The payload is our envelope, `{ messageId, type, occurredAt, schemaVersion: 1, payload }`. The payload fields are in open question Q10 of the design doc. `mocks/src/booking-cancelled-publisher.ts` builds one.

Expected:

- A valid message for your event: the worker cancels it (see `docker compose logs event-worker`).
- A malformed message: it lands in `g2.event-service.booking-cancelled.dlq`.

## Stop

```sh
docker compose down          # ours; add -v to delete the data
# and in Group 4's repo:
docker compose down
```

## What is not covered

- Promoter routes through the Gateway (needs the `jwksUrl` change).
- `GET /events`, create and publish (not built yet).
- Deploying to AWS: that is separate work.
