# 0008. Idempotent consumer and dead-letter queue

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Delivery between groups is at-least-once (spec §4.2): the broker redelivers a message whose ack was lost, and
Group 5 may publish the same `BookingCancelled` twice. Handling it twice must not cancel the event twice or put
two `EventCancelled` messages in the outbox. A message that cannot be understood, or a handler that keeps
failing, must not block the queue or loop forever.

## Decision

The handler records the message id in a `processed_message` table **in the same transaction** as the state change
and the outbox row; a message whose id is already there is acknowledged and ignored. On the queue:

- A message that is not valid JSON or does not match the contract (for example no `bookingId`) is dead-lettered
  at once, without requeue.
- A handler failure (for example the database is briefly down) is requeued once; if it fails again the message
  is dead-lettered.

Dead-lettered messages go through the `event-service.dlx` exchange to `event-service.booking-cancelled.dlq`.

## Alternatives considered

- **Natural idempotency only (cancelling a cancelled event is a no-op)** — a redelivered message racing a state
  read could emit `EventCancelled` twice.
- **Broker-side deduplication** — RabbitMQ does not offer it.
- **Requeue forever** — a poison message becomes a hot loop that starves the valid ones.

## Consequences

- Positive: a duplicate acts once; a bad message cannot block the queue; a transient failure gets a second
  chance.
- Negative: the dead-letter queue must be inspected by hand, there is no alert or replay yet. `processed_message`
  only grows: there is no cleanup yet.

## References

Spec §4.2; infrastructure design (2026-12-05) §5 PR 3;
`src/adapters/messaging/booking-cancelled-consumer.ts`, `src/application/commands/handle-booking-cancelled.ts`.
