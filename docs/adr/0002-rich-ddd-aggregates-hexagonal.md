# 0002. Rich DDD aggregates inside hexagonal layers

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

The business rules (event life cycle, ownership, capacity, tickets sold, booking rules) are the part most likely
to be wrong, and they must hold whatever operation changes an event. Data from other groups (venue capacity,
tickets sold, booking ids) must be fetched without the rules depending on HTTP or the database.

## Decision

Classic DDD (Evans, Vernon, Richardson): `Event` and `Promoter` are rich, mutable aggregate roots. Each business
operation is a method that checks the rule **and** applies the change (`event.publish(venue, now)`), recording
domain events. Value objects are immutable; the life cycle is a transition table used inside the aggregate.
The code is layered hexagonally: `domain/` (no I/O, imports nothing outside itself), `application/` (one file per
command or query, thin, talking to the outside through `ports.ts`), `adapters/` (Prisma, HTTP, broker), `main/`
(composition roots). Data from other groups is fetched by the use case and passed to the aggregate as arguments.

## Alternatives considered

- **Rules-only domain, with the state changes in the use cases** — tried first and rejected: a command could
  change data without calling the rule (Fowler's "anemic domain model"), and it is not what the course
  bibliography describes.
- **One class per state (State pattern)** — tried for the life cycle and dropped: the states carry no behaviour of
  their own, so a transition table is simpler.

## Consequences

- Positive: rules cannot be bypassed; the domain is unit-tested in milliseconds without a database; fakes of the
  ports stand in for other groups.
- Negative: more files and mapping (`toSnapshot`/`fromSnapshot`) than a CRUD design; multi-step operations must
  expose their checks separately (`checkBooking`, `checkEdit`) so they run before Group 5 is called.

## References

Codebase organisation design (2026-11-28) §7 and §9; `src/domain/`, `src/application/ports.ts`.
