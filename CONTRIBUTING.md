# Contributing

Everything here is a default, not a law. Change any convention via PR.

Only these block a merge: build and typecheck, tests with at least 50% coverage, Prettier formatting, a clean gitleaks scan of the full history. The rest is recommended.

## Workflow

- Trunk-based. Branch from `main`: `feat/<issue>-short-name`, `fix/<issue>-short-name`, `chore/<short-name>`.
- Open a PR into `main` using the template. At least one review is recommended. CI must be green.
- Keep branches short-lived.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`. Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`, `perf`. Suggested scopes: `promoter`, `event`, `contracts`, `mocks`, `ci`, `infra`, `docs`, `deps`.

```
feat(event): publish EventPostponed through the outbox
fix(promoter): return 404 problem+json for unknown promoter
chore(deps): bump vitest
```

This is a convention, not enforced by tooling.

## Code conventions

- Files `kebab-case.ts`, types and classes `PascalCase`, functions and variables `camelCase`.
- ESM everywhere (`"type": "module"`), imports of local files with `.js` extension (NodeNext).
- Prettier formats; run `npm run format`.

## Architecture (recommended default)

Hexagonal layers per service: `domain` (pure rules), `application` (use cases and ports), `adapters` (HTTP, Prisma, broker, clients), `main` (composition roots). Dependency rule: `domain` imports nothing from outside; `application` imports `domain`; `adapters` and `main` may import everything. ESLint warns on violations. See design doc section 7.

## Microservice conventions (defaults)

- **12-factor config:** everything via environment variables; add each new one to `.env.example`.
- **Health:** `GET /health/live` and `GET /health/ready`.
- **Logs:** pino, JSON, to stdout.
- **Correlation:** accept or generate `X-Request-Id`, log it, propagate it on outgoing calls.
- **Errors:** `application/problem+json` (RFC 9457).
- **Graceful shutdown** on SIGTERM (stop accepting, drain, close connections).
- **No shared database** and **no cross-service imports**. Share only through `packages/contracts` or HTTP/messages.
- **API paths** as in spec section 4.1, no `/v1` prefix. Messages are versioned through `schemaVersion`.

## Adding an integration

1. `npm install <lib> -w services/<name>` (install in your workspace only).
2. Add an adapter folder under `src/adapters/` behind a port.
3. Add env vars and a line in `.env.example`.
4. Run it locally with a `docker-compose.override.yml` (git-ignored, merged automatically by Compose) or add a new compose service if the team needs it.
5. A new workspace under `packages/` or `services/` (with a Dockerfile) is picked up by CI automatically; no central config to edit.

## Testing and coverage

Vitest (+ Supertest). Run `npm test` or `npm run test:coverage`. Thresholds are 50% for lines, branches, functions and statements, defined as `COVERAGE_THRESHOLD` in `vitest.shared.ts`. Entry points (`src/main/**`), `src/config.ts` and barrel `index.ts` files are excluded from coverage.

## Recommended branch protection (once the repo exists)

- Require a pull request before merging to `main`.
- Require status checks `quality` and `docker-build`.
- Require at least 1 approval.
- Block force pushes to `main`.

## These conventions are defaults

Disagree with something? Open a PR that changes the convention and this file together.
