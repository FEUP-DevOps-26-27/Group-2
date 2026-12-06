# application

Use cases. Thin: orchestrate the domain through ports; know nothing about HTTP, SQL or the broker.

Every command has the same shape (business rules live in the `Event` aggregate, not here):

```ts
const event = await events.get(eventId); // EventRepository
event.assertOwnedBy(userId);
const venue = await places.getVenue(placeId); // Group 5, via the anti-corruption layer
event.publish(venue, clock.now()); // rule + change + domain event
await uow.transaction(async (tx) => {
  await tx.events.save(event); // optimistic concurrency on `version`
  await tx.outbox.addAll(event.pullDomainEvents().map(toIntegrationEvent));
});
```

## Layout (recommended)

One file per spec operation, kebab-case. `ports.ts` holds the interfaces that adapters implement.

- `commands/`: `create-event.ts`, `update-event.ts`, `delete-event.ts`, `book-place.ts`, `publish-event.ts`,
  `postpone-event.ts`, `cancel-event.ts`, `complete-event.ts`, `handle-booking-cancelled.ts`
- `queries/`: `get-event-details.ts`, `find-events.ts`, `list-my-events.ts`, `request-places.ts`,
  `get-event-rating.ts`, `get-review-eligibility.ts`
- `ports.ts`: repository, outbox, places/tickets/reviews/promoter clients, clock.

## Rules

- Owner reads call `placeCopyRefresh.refresh(event)` / `refreshAll(events)` before mapping the response; public reads never call Places. If Places is down the stored copy is returned (fallback).
- The Rebooking flow is written once and reused by book-place, update-event and postpone-event.
- Transactional outbox: state change and the outbox row are written in the same DB transaction; the worker
  relays outbox rows to the broker. Never publish to the broker directly from a use case.
- See design doc sections 7 and 8 for the spec -> operation mapping.
