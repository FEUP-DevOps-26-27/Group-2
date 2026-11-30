# Promoter service

Owns the **Promoter** entity (spec section 2.1): registration, profile updates, profile and tax ID lookups. Single table `promoter` with a unique `taxId`. No worker, no broker.

Design: [`docs/2026-11-28-codebase-organization-design.md`](../../docs/2026-11-28-codebase-organization-design.md) (sections 5, 7, 8).

This is a skeleton: platform code only (config, logger, Express app, health, request id, problem+json, graceful shutdown). The business operations are still to be implemented.

## Run

From the repo root (after `npm install`):

```sh
npm run dev -w @group2/promoter-service
npm test -w @group2/promoter-service
npm run test:coverage -w @group2/promoter-service
docker build -f services/promoter-service/Dockerfile -t promoter-service .
docker run --rm -p 3001:3001 promoter-service
```

Endpoints: `GET /health/live`, `GET /health/ready`.

## Environment

| Variable       | Default       | Notes                                                 |
| -------------- | ------------- | ----------------------------------------------------- |
| `NODE_ENV`     | `development` | `development`, `test`, `production`                   |
| `PORT`         | `3001`        |                                                       |
| `LOG_LEVEL`    | `info`        | pino levels, or `silent`                              |
| `DATABASE_URL` | unset         | Optional for now; required once the DB adapter exists |

## Layout

```
src/
  config.ts            env parsing (zod)
  main/api.ts          composition root, graceful shutdown
  domain/              entities and rules (README)
  application/         commands/, queries/, ports.ts (README)
  adapters/http/       Express app, request id, problem+json
  adapters/db/         Prisma repository (README)
  shared/logger.ts     pino
prisma/                schema + migrations (later)
test/unit, test/integration
```

The hexagonal folders are a recommendation (`domain <- application <- adapters`), not enforced.
