# 0006. Optimistic concurrency with a version column

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Two requests can load the same event, change it and save it: for example, a promoter edits the event while the
`BookingCancelled` consumer cancels it. Without a check, the second save silently overwrites the first.

## Decision

Each aggregate row has a `version`. The repository's `update` saves only if the stored version still equals the
version that was loaded, and increments it; otherwise it throws `ConcurrencyConflictError`, returned as 409
`concurrency-conflict`. Every write to an event goes through `update`, including the refresh of the place name and
city from Group 5.

## Alternatives considered

Not recorded in the design docs (TODO for the team, if the report needs it).

## Consequences

- Positive: lost updates are impossible; no locks are held while a command waits on another group's API.
- Negative: the losing request gets a 409 and must retry; flows that must not fail after a Group 5 booking
  (Rebooking, spec §4.3) must reload and reapply on conflict (PR 2).

## References

Codebase organisation design (2026-11-28) §7, §9; `src/adapters/db/prisma-event-repository.ts` (`update`).
