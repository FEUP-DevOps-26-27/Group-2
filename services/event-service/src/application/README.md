# application

Use cases. Orchestrate domain objects through ports; know nothing about HTTP, SQL or the broker.

## Layout (recommended)

One file per spec operation, kebab-case. `ports.ts` holds the interfaces that adapters implement.

- `commands/`: `create-event.ts`, `update-event.ts`, `delete-event.ts`, `book-place.ts`, `publish-event.ts`,
  `postpone-event.ts`, `cancel-event.ts`, `complete-event.ts`, `handle-booking-cancelled.ts`
- `queries/`: `get-event-details.ts`, `find-events.ts`, `list-my-events.ts`, `request-places.ts`,
  `get-event-rating.ts`, `get-review-eligibility.ts`
- `ports.ts`: repository, outbox, places/tickets/reviews/promoter clients, clock.

## Rules

- The Rebooking flow is written once and reused by book-place, update-event and postpone-event.
- Transactional outbox: state change and the outbox row are written in the same DB transaction; the worker
  relays outbox rows to the broker. Never publish to the broker directly from a use case.
- See design doc sections 7 and 8 for the spec -> operation mapping.
