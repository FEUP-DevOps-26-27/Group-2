import { EventNotFoundError } from '../../domain/errors.js';
import type { EventRepository, PlacesClient, UnitOfWork } from '../ports.js';

/**
 * deleteEvent (spec §2.3): removes a DRAFT owned by the caller.
 *
 * Order: load, owner and DRAFT checks, then the booking (if any) is cancelled with Places (Group 5)
 * BEFORE the event is removed. If Places cannot be reached (503) the event stays, so the promoter
 * can retry; removing first could leave a booking nobody can release. Places answering 404 (no such
 * booking) counts as success (`PlacesClient.cancelBooking`).
 */
export class DeleteEvent {
  constructor(
    private readonly events: EventRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly places: PlacesClient,
  ) {}

  async execute(eventId: string, userId: string): Promise<void> {
    const event = await this.events.findById(eventId);
    if (event === null) throw new EventNotFoundError(eventId);
    event.assertOwnedBy(userId);
    event.assertCanBeDeleted();

    if (event.reservationId !== null) await this.places.cancelBooking(event.reservationId);

    // Version-checked: a concurrent change since the load (e.g. a new booking) gives 409.
    await this.unitOfWork.run((tx) => tx.events.delete(event));
  }
}
