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
├─ docker-compose.yml      both services, two Postgres instances, broker
├─ docker-compose.observability.yml  opt-in Prometheus, Tempo, Loki, Alloy, Grafana (see observability/)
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

Observability (metrics, traces, logs in Grafana) is opt-in: `docker compose -f docker-compose.yml -f docker-compose.observability.yml up --build`, see [observability/README.md](observability/README.md).

Dockerfiles are built with the repo root as context: `docker build -f services/<name>/Dockerfile .`.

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

CD (publishing images, deploying) is not set up yet; it is tracked in #37.

## Issues

Work is tracked in GitHub Issues using the feature and bug templates. See [CONTRIBUTING.md](CONTRIBUTING.md).
