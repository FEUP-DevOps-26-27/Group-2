# Group 2: Promoters & Events

Two Node/TypeScript microservices for the Promoters & Events subsystem:

- **promoter-service**: promoter REST API (own PostgreSQL).
- **event-service**: event REST API, plus a worker (outbox relay, Event Ends job, `BookingCancelled` consumer) (own PostgreSQL, broker).

Design and rationale: [docs/2026-11-28-codebase-organization-design.md](docs/2026-11-28-codebase-organization-design.md). The course spec (`G2_d1.pdf`) can be added under `docs/`.

## Repo layout

```
.
├─ packages/contracts/     message schemas shared by services
├─ services/
│  ├─ promoter-service/    own package.json, Dockerfile, tests
│  └─ event-service/       own package.json, Dockerfile, tests
├─ mocks/                  fake Group 1, 3 and 5 APIs (placeholder, see its README)
├─ load/                   k6 demo traffic (scripts/demo.sh traffic)
├─ docs/                   design doc and spec
├─ .github/                CI workflow, issue and PR templates
├─ docker-compose.yml      the whole subsystem: both services, two Postgres, broker, mocks, Prometheus/Tempo/Loki/Alloy/Grafana
├─ vitest.shared.ts        shared test and coverage config (threshold lives here)
└─ tsconfig.base.json, eslint.config.mjs, .prettierrc.json
```

New workspaces (`packages/*`, `services/*`) are picked up by npm, CI and Docker builds automatically.

## Prerequisites

- Node 24 (`.nvmrc`)
- Docker with Compose

## Quickstart

```sh
cp .env.example .env
npm install
docker compose up --build
# or develop one service locally:
npm run dev -w services/event-service
```

The same command starts the observability stack (metrics, traces, logs in Grafana on http://localhost:3000), see [observability/README.md](observability/README.md). `docker compose down` keeps the data (named volumes); `down -v` deletes it. Run `docker compose down -v` once after upgrading from the old `guest` broker.

The `edge` service (http://localhost:8000, `EDGE_PORT`) is the one entry point for Group 4's Gateway: `/events` and `/me` go to the event service, `/promoters` to the promoter service. The local broker is a copy of Group 4's; its management UI is at http://localhost:15672 (`dcn_admin` / `local-dev-password`). To run against Group 4's real local platform, see [docs/integration/group4-local.md](docs/integration/group4-local.md).

Dockerfiles are built with the repo root as context: `docker build -f services/<name>/Dockerfile .`.

## Demo: checks in rubric order

Copy and run from the repo root, top to bottom, on the local stack. The `| jq` lines need `jq`. Host ports
are the `.env.example` defaults; if one is taken, set it in `.env` (e.g. `EDGE_PORT=8800`) and export
`EDGE=http://localhost:8800` for `scripts/demo.sh`.
The explanations, and what to show in each tab, are in [docs/demo.md](docs/demo.md). Every
`scripts/demo.sh` step creates the data it needs, so steps can be repeated.

**0. Start ([details](docs/demo.md#before-the-demo))**

```sh
cp .env.example .env
docker compose up -d --build --wait     # every service healthy: APIs, worker, databases, broker, mocks, observability
scripts/demo.sh seed                    # events in DRAFT, DRAFT with a place, PUBLISHED, CANCELLED
docker compose down && docker compose up -d --wait   # the seeded events are still there (named volumes)
```

**1. The scenario ([details](docs/demo.md#1-the-scenario))**

```sh
scripts/demo.sh flow    # registerPromoter -> createEvent -> requestPlaces -> bookPlace -> publish -> postpone
```

**2. Operations and OpenAPI ([details](docs/demo.md#2-three-operations-and-the-openapi-endpoints))**

```sh
eval "$(scripts/demo.sh token)"                    # EDGE, TOKEN, CLIENT_TOKEN, PROMOTER_ID, DRAFT_ID, EVENT_ID
H="Authorization: Bearer $TOKEN"; J='content-type: application/json'
curl -s "$EDGE/events/$EVENT_ID" | jq             # getEventDetails -> 200; any other operation: table in docs/demo.md
curl -s localhost:3002/openapi.json | jq '.paths | keys'   # event service, same as openapi/event-service.yaml
curl -s localhost:3001/openapi.json | jq '.paths | keys'   # promoter service, same as openapi/promoter-service.yaml
npx @redocly/cli lint openapi/*.yaml               # valid
```

**3. Security ([details](docs/demo.md#3-security-401-then-403-then-200))**

```sh
scripts/demo.sh security   # roles client vs client,promoter; then 401 -> 403 forbidden-role -> 403 not-event-owner -> 200
```

**4. Async messaging ([details](docs/demo.md#4-an-event-and-the-consumer-reacting))**

```sh
scripts/demo.sh cancel-booking   # BookingCancelled consumed by the worker -> event CANCELLED -> EventCancelled published
```

RabbitMQ UI at http://localhost:15672 (`dcn_admin` / `local-dev-password`): the queue
`g2.event-service.booking-cancelled` has one consumer, its `.dlq` is empty.

**5. Resilience ([details](docs/demo.md#5-two-resilience-failures))**

```sh
scripts/demo.sh breaker    # 503, breaker opens, 503 without calling Places, after 10 s closes -> 200
scripts/demo.sh timeout    # Places answers in 6 s, our client gives up at 3 s -> 503 in ~3 s
scripts/demo.sh fallback   # Places down, the owner still reads the event -> 200 with the stored place copy
```

**6. Observability ([details](docs/demo.md#6-dashboard-traffic-and-the-trace))**

```sh
curl -s localhost:3002/metrics | grep -E '^http_(requests|errors)_total|^http_request_duration_seconds_count' | head   # event-api
curl -s localhost:3001/metrics | grep -E '^http_(requests|errors)_total|^http_request_duration_seconds_count' | head   # promoter-api
scripts/demo.sh traffic 120   # k6: steady traffic for 2 min, Places fails in the middle third; summary at the end
```

Grafana at http://localhost:3000, dashboard "Event service": rate, errors and p95 per route and per service.
Run `scripts/demo.sh timeout`, then in _Errors and warnings_ click the 503's `TraceID`: the 3 s span is the
call to Places.

**7. CI, secrets, project management ([details](docs/demo.md#7-ci-the-secret-scan-issues-and-pull-requests))**

- Green runs on `main`: [CI](https://github.com/FEUP-DevOps-26-27/Group-2/actions/workflows/ci.yml?query=branch%3Amain+is%3Asuccess).
  A run that failed the coverage gate: [run 48771889166](https://github.com/FEUP-DevOps-26-27/Group-2/actions/runs/48771889166).
- Secret scan over the whole history (no findings):
  `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact -v` (Git Bash on
  Windows: prefix `MSYS_NO_PATHCONV=1` and use `$(pwd -W)`).
- [Issues](https://github.com/FEUP-DevOps-26-27/Group-2/issues?q=is%3Aissue) (assignees) and
  [pull requests](https://github.com/FEUP-DevOps-26-27/Group-2/pulls?q=is%3Apr).

**8. Architecture ([details](docs/demo.md#8-architecture-walkthrough))**

```sh
scripts/demo.sh architecture   # services running, a command and a query, a sync call, data from Places
```

**9. Integrated system** (Group 4's Gateway, Users and broker, plus our subsystem, from one config)

It uses the same host ports as the local stack, so stop that first. Group 4's part publishes fixed ports
(8080, 5672, 15672, 9090; blocker B7), which must be free; ours is `G2_EDGE_PORT` (8000).

```sh
docker compose down
(cd deploy/integration && docker compose up -d --build --wait && bash smoke.sh)   # every line OK
(cd deploy/integration && bash e2e-scenario.sh)   # steps 0-7 with Group 5's real Places: "all steps passed"
(cd deploy/integration && docker compose down -v)
```

The end-to-end scenario (#39): a promoter creates an event, gets places from Group 5 and books one, publishes
it; the venue manager cancels the booking at Group 5; `BookingCancelled` cancels our event and Group 5 consumes
our `EventCancelled`. Everything goes through Group 4's Gateway, tokens and broker. On Docker Desktop for
Windows, prefix the `up` with `COMPOSE_BAKE=false` (Group 5 is built from its git repository, which bake
mishandles there).

Between rehearsals: `scripts/demo.sh fault ok` if a step was interrupted; `docker compose down -v` starts
from empty databases.

## Run Group 2 on your machine (other groups)

`deploy/compose.g2.yaml` is our subsystem as a block for your own compose: every name starts with `g2-` and
only `g2-edge` (the one base URL: `/events`, `/me`, `/promoters`) is published. Include it next to Group 4's
platform; the defaults already use Group 4's `broker` and `gateway`:

```yaml
include:
  - https://github.com/FEUP-DevOps-26-27/Group-2.git#<commit>:deploy/compose.g2.yaml
```

Group 4's Gateway reaches us with `G2_URL=http://g2-edge:8000`. Add `--profile mocks` to get our fakes of
Groups 1, 3 and 5. Images: `ghcr.io/feup-devops-26-27/group-2/*:main` (or `docker compose up --build`).
Our own integrated system (Group 4's platform + us) is `deploy/integration/` (`cd deploy/integration &&
docker compose up -d --build --wait && bash smoke.sh`), also run in CI. Rules for combining every group:
[docs/integration/cross-group-compose.md](docs/integration/cross-group-compose.md). What still waits on
someone: [docs/integration/blockers.md](docs/integration/blockers.md).

## Production

One AWS EC2 instance with Docker Compose, behind Caddy (HTTPS): the base URL for Group 4's Gateway.
`docker compose -f deploy/prod/compose.yaml up -d --build`, with `deploy/prod/.env` filled in. Every green
CI run on `main` is deployed by `.github/workflows/deploy.yml`. Steps in
[deploy/prod/README.md](deploy/prod/README.md).

## Scripts

Run from the root (each runs in every workspace that defines it) or per workspace with `-w <path>`.

| Script                  | What it does                               |
| ----------------------- | ------------------------------------------ |
| `npm run build`         | Compile all workspaces                     |
| `npm run dev -w <path>` | Run one workspace in watch mode            |
| `npm run lint`          | ESLint (boundary rules are warnings)       |
| `npm run typecheck`     | `tsc --noEmit` everywhere                  |
| `npm test`              | Unit/integration tests                     |
| `npm run test:coverage` | Tests with coverage and the 50% thresholds |
| `npm run format`        | Prettier write                             |
| `npm run format:check`  | Prettier check                             |

Demo helpers: `scripts/demo.sh <step>` (see [Demo](#demo-checks-in-rubric-order)); its `traffic` step runs the
k6 script in `load/`.

## CI

GitHub Actions, see `.github/workflows/`.

**Blocks a merge:** Prettier formatting, typecheck, build, tests with at least 50% coverage (lines, branches, functions, statements), the gitleaks scan of the full history, Docker image builds.

**Warns only:** ESLint architectural boundary rules.

Secret scan, same as CI, over the whole history: `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact -v` (on Git Bash for Windows, prefix `MSYS_NO_PATHCONV=1` and use `$(pwd -W)`).

CD: every push to `main` publishes the images to GHCR (`ci.yml`, job `publish`), and every green CI run on `main` is deployed to production (`deploy.yml`, see [Production](#production)).

## Issues

Work is tracked in GitHub Issues using the feature and bug templates. See [CONTRIBUTING.md](CONTRIBUTING.md).
