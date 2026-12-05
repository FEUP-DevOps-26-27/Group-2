# 0005. Transactional outbox, written through a unit of work

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Most commands change an event **and** must tell other groups (Group 3 creates tickets on `EventPublished`,
refunds on `EventCancelled`, …). The database and the broker are two systems with no shared transaction:
saving then publishing loses the message if the process dies in between; publishing then saving announces a
change that may never be stored. The spec requires the change and its message in one local transaction (§4.3).

## Decision

Messages are written to an `outbox` table in the **same database transaction** as the event change; a separate
relay in the worker publishes them later and marks them sent (PR 3). Commands get that transaction through a
`UnitOfWork` port: `unitOfWork.run(async (tx) => { … tx.events.update(event); tx.outbox.add(messages) })`, where
every port in `tx` is bound to one Prisma interactive transaction. Domain events are mapped to the published
message schemas (and validated against them) before they are stored.

## Alternatives considered

- **Publish directly from the request handler** — loses or invents messages on failure (see Context).
- **Pass a transaction handle to every repository method** — leaks Prisma into `application/` and makes it easy
  to forget the handle on one call.

## Consequences

- Positive: no message is lost and none is sent for a change that was rolled back; the broker can be down
  without failing requests.
- Negative: delivery is at-least-once (the relay can publish and die before marking the row), so consumers must
  be idempotent; messages arrive with the relay's delay. The relay is `adapters/messaging/outbox-relay.ts`.

## References

Spec §4.3; codebase organisation design (2026-11-28) §3, §9; infrastructure design (2026-12-05) §5;
`src/application/ports.ts` (`UnitOfWork`), `src/adapters/db/prisma-unit-of-work.ts`.
