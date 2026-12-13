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

## CI

GitHub Actions, see `.github/workflows/`.

**Blocks a merge:** Prettier formatting, typecheck, build, tests with at least 50% coverage (lines, branches, functions, statements), the gitleaks scan of the full history, Docker image builds.

**Warns only:** ESLint architectural boundary rules.

Secret scan, same as CI, over the whole history: `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact -v` (on Git Bash for Windows, prefix `MSYS_NO_PATHCONV=1` and use `$(pwd -W)`).

CD: every push to `main` publishes the images to GHCR (`ci.yml`, job `publish`), and every green CI run on `main` is deployed to production (`deploy.yml`, see [Production](#production)).

## Issues

Work is tracked in GitHub Issues using the feature and bug templates. See [CONTRIBUTING.md](CONTRIBUTING.md).
