# 0001. One repository, two independent services, a shared contracts package

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Group 2 owns two microservices (Promoter, Event). The Event service publishes five messages and consumes one;
the message schemas are what other groups depend on. Five people work on the code over one semester.

## Decision

One repository with npm workspaces: `services/promoter-service`, `services/event-service`, and
`packages/contracts`, which holds only the message schemas (Zod) and shared names. Each service keeps its own
`package.json`, Dockerfile, database, migrations and tests, and the services never import each other.

## Alternatives considered

- **One repository per service, plus one for contracts** — strongest isolation, but every schema change becomes
  three pull requests and a published version bump: too much synchronisation for five people in one semester.
- **One repository, no shared package (each service copies the schemas)** — copies drift apart silently, and the
  schemas are the one thing other groups depend on, so they need a single definition.

## Consequences

- Positive: one pull request can change a schema and the code that publishes it; one CI; one `docker compose up`.
- Negative: independence is kept by rule, not by repository boundary; the "no cross-import" rule is enforced only
  by lint warnings and review.

## References

Codebase organisation design (2026-11-28) §4; `eslint.config.mjs` boundary rules; `packages/contracts`.
