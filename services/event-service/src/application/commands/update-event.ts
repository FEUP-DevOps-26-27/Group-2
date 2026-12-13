import { EventEdit, type EditFacts, type EventDetailsInput } from '../../domain/event-details.js';
import { EventNotFoundError } from '../../domain/errors.js';
import type { Event } from '../../domain/event.js';
import { PlaceBooking, type Venue } from '../../domain/place.js';
import type { BookingFlow } from '../booking-flow.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { EventRepository, PlacesClient, TicketsClient, UnitOfWork } from '../ports.js';

export interface UpdateEventInput extends EventDetailsInput {
  /** The venue the event must have; the current placeId (or none) keeps the place. */
  placeId?: string | undefined;
}

/**
 * updateEvent (spec §2.3, §4.3): new details for a DRAFT or PUBLISHED event, optionally a new place.
 *
 * Order:
 * 1. The edit is checked (400), then load, owner and state checks (403, 409).
 * 2. Only the facts the edit needs are fetched (`editRequirements`): the capacity of the place the
 *    event will have, from Places (Group 5), and the tickets already taken, from Tickets (Group 3,
 *    only while PUBLISHED). Either one down gives 503; there is no fallback to 0.
 * 3. `checkEdit`: maxTickets above the capacity or below the tickets taken gives 409, before any
 *    booking is requested.
 * 4. Same place: the edit is saved with the loaded version (409 if the event changed meanwhile).
 *    New place: the shared BookingFlow books it (Booking if the event has none, Rebooking if it has
 *    one), then the edit and the new booking are saved.
 *
 * A PUBLISHED event announces a new place with EventPlaceChanged and a new title or maxTickets
 * (same place) with EventUpdated, written to the outbox in the same transaction as the event.
 */
export class UpdateEvent {
  constructor(
    private readonly events: EventRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
    private readonly places: PlacesClient,
    private readonly tickets: TicketsClient,
    private readonly bookingFlow: BookingFlow,
  ) {}

  async execute(eventId: string, userId: string, input: UpdateEventInput): Promise<void> {
    const edit = EventEdit.create(input);

    const loaded = await this.events.findById(eventId);
    if (loaded === null) throw new EventNotFoundError(eventId);
    loaded.assertOwnedBy(userId);
    loaded.assertCanBeUpdated();

    const needs = loaded.editRequirements(edit);
    const targetPlaceId = needs.placeChanges ? edit.placeId : loaded.booking?.placeId;
    const [venue, ticketsTaken] = await Promise.all([
      needs.placeCapacity && targetPlaceId !== undefined
        ? this.places.getVenue(targetPlaceId)
        : undefined,
      needs.ticketsSold ? this.tickets.ticketsTaken(eventId) : undefined,
    ]);
    const facts: EditFacts = { placeCapacity: venue?.capacity, ticketsSold: ticketsTaken };
    loaded.checkEdit(edit, facts);

    if (!needs.placeChanges) {
      loaded.changeDetails(edit, facts);
      await this.save(loaded);
      return;
    }

    await this.bookNewPlace(loaded, edit, facts, venue!);
  }

  /** Books the new venue (Booking or Rebooking), then saves the edit with that booking. */
  private async bookNewPlace(
    loaded: Event,
    edit: EventEdit,
    facts: EditFacts,
    venue: Venue,
  ): Promise<void> {
    const eventId = loaded.eventId;
    await this.bookingFlow.bookAndSave(
      {
        eventId,
        promoterId: loaded.promoterId,
        venueId: venue.placeId,
        days: loaded.schedule.bookingDays(),
        currentReservationId: loaded.reservationId,
      },
      // Repeatable (BookingFlow rule): reloads the event on every attempt.
      (reservationId) =>
        this.unitOfWork.run(async (tx) => {
          const fresh = await tx.events.findById(eventId);
          if (fresh === null) throw new EventNotFoundError(eventId);
          fresh.changeDetails(edit, facts, PlaceBooking.forVenue(venue, reservationId));
          await tx.events.update(fresh);
          await tx.outbox.add(this.integrationEvents.toOutboxMessages(fresh.pullDomainEvents()));
        }),
    );
  }

  private save(event: Event): Promise<void> {
    return this.unitOfWork.run(async (tx) => {
      await tx.events.update(event);
      await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
    });
  }
}
