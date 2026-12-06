# 0003. API and worker as two processes from one image, with exactly one worker

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Besides HTTP requests, the Event service has background work: relaying the outbox to the broker, the scheduled
"Event Ends" job that completes finished events, and consuming `BookingCancelled`. The scheduled job and the
relay must not run twice at the same time.

## Decision

One Docker image, two entry points: `main/api.ts` (HTTP; may run several replicas) and `main/worker.ts` (outbox
relay, Event Ends job, consumer; **exactly one** replica). Compose runs them as `event-api` and `event-worker`.

## Alternatives considered

Not recorded in the design docs (TODO for the team, if the report needs it).

## Consequences

- Positive: the API scales without duplicating background work; a slow job never delays HTTP requests; one
  build serves both.
- Negative: the single worker is a single point of delay (not of data loss: unsent messages wait in the outbox).
  Running more than one worker would need locking, which the outbox relay prepares for (`SKIP LOCKED`, PR 3).

## References

Codebase organisation design (2026-11-28) §6–§7; `docker-compose.yml`; `src/main/worker.ts`.
