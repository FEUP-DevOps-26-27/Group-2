import { EventNotFoundError } from '../../domain/errors.js';
import type { BookingFlow } from '../booking-flow.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { EventRepository, PlacesClient, UnitOfWork } from '../ports.js';

export interface BookedPlace {
  eventId: string;
  placeId: string;
  reservationId: string;
  placeName: string;
  city: string;
}

/**
 * bookPlace (spec §2.3, §4.3): books `placeId` for a DRAFT with Places (Group 5).
 *
 * Order: load, owner and DRAFT checks, read the venue, capacity check (409, before any booking is
 * requested), then the shared Booking/Rebooking flow. A first booking is compensated if the save
 * fails; an event that already has a booking is rebooked (`replacesBookingId`).
 */
export class BookPlace {
  constructor(
    private readonly events: EventRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
    private readonly places: PlacesClient,
    private readonly bookingFlow: BookingFlow,
  ) {}

  async execute(eventId: string, userId: string, placeId: string): Promise<BookedPlace> {
    const loaded = await this.events.findById(eventId);
    if (loaded === null) throw new EventNotFoundError(eventId);
    loaded.assertOwnedBy(userId);
    loaded.assertCanBookPlace();

    const venue = await this.places.getVenue(placeId);
    loaded.checkBooking(venue);

    const saved = await this.bookingFlow.bookAndSave(
      {
        eventId,
        promoterId: loaded.promoterId,
        venueId: placeId,
        days: loaded.schedule.bookingDays(),
        currentReservationId: loaded.reservationId,
      },
      (reservationId) =>
        this.unitOfWork.run(async (tx) => {
          const fresh = await tx.events.findById(eventId);
          if (fresh === null) throw new EventNotFoundError(eventId);
          fresh.bookPlace(venue, reservationId);
          await tx.events.update(fresh);
          await tx.outbox.add(this.integrationEvents.toOutboxMessages(fresh.pullDomainEvents()));
          return fresh;
        }),
    );

    const booking = saved.booking;
    if (booking === null) throw new Error(`Event ${eventId} has no booking after bookPlace`);
    return {
      eventId,
      placeId: booking.placeId,
      reservationId: booking.reservationId,
      placeName: booking.placeName,
      city: booking.city,
    };
  }
}
