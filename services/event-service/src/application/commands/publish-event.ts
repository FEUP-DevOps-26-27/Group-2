import { EventNotFoundError } from '../../domain/errors.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { EventRepository, PlacesClient, UnitOfWork } from '../ports.js';

/**
 * publishEvent (spec §2.3): DRAFT → PUBLISHED.
 *
 * Order: load, owner check, then the preconditions that need no venue (DRAFT, a booked place, a
 * start in the future), so Places is not called for a request that must fail anyway. Then the venue
 * is read from Places (Group 5, GET /venues/{venueId}) for the capacity check (maxTickets <=
 * capacity) and the refreshed name and city. Finally the state change and EventPublished are saved
 * in one transaction (transactional outbox).
 *
 * The save uses the loaded version: if the event changed meanwhile (for example a Rebooking to
 * another venue), it fails with 409 instead of publishing with a venue that is not the booked one.
 */
export class PublishEvent {
  constructor(
    private readonly events: EventRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
    private readonly places: PlacesClient,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async execute(eventId: string, userId: string): Promise<void> {
    const event = await this.events.findById(eventId);
    if (event === null) throw new EventNotFoundError(eventId);
    event.assertOwnedBy(userId);
    event.checkPublish(this.clock());

    const venue = await this.places.getVenue(event.booking!.placeId);

    event.publish(venue, this.clock());
    await this.unitOfWork.run(async (tx) => {
      await tx.events.update(event);
      await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
    });
  }
}
