import { EventNotFoundError } from '../../domain/errors.js';
import { EventSchedule } from '../../domain/event-schedule.js';
import type { Event } from '../../domain/event.js';
import type { BookingFlow } from '../booking-flow.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { EventRepository, UnitOfWork } from '../ports.js';

/**
 * postponeEvent (spec §2.3): new dates for a PUBLISHED event, which stays PUBLISHED.
 *
 * Order: the new dates are checked (400), then load, owner and state checks (403, 409) and the
 * new end in the future (400), all before Places is called. Then:
 * - Same booked days (only the time changes): no call to Places; the dates are saved.
 * - The booked days change: a Rebooking of the same venue for the new days through the shared
 *   BookingFlow (Places refusing gives 409 or 422, Places down gives 503, and nothing is saved);
 *   the new dates and the new booking id are saved.
 * Either way EventPostponed is written to the outbox in the same transaction as the event.
 */
export class PostponeEvent {
  constructor(
    private readonly events: EventRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
    private readonly bookingFlow: BookingFlow,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async execute(
    eventId: string,
    userId: string,
    newStartDateTime: Date,
    newEndDateTime: Date,
  ): Promise<void> {
    const schedule = EventSchedule.create(newStartDateTime, newEndDateTime);

    const loaded = await this.events.findById(eventId);
    if (loaded === null) throw new EventNotFoundError(eventId);
    loaded.assertOwnedBy(userId);
    loaded.checkPostpone(schedule, this.clock());

    const booking = loaded.booking;
    if (booking === null || !loaded.needsRebookingFor(schedule)) {
      await this.save(eventId, (event) => event.postpone(schedule, this.clock()));
      return;
    }

    await this.bookingFlow.bookAndSave(
      {
        eventId,
        promoterId: loaded.promoterId,
        venueId: booking.placeId,
        days: schedule.bookingDays(),
        currentReservationId: booking.reservationId,
      },
      (reservationId) =>
        this.save(eventId, (event) => event.postpone(schedule, this.clock(), reservationId)),
    );
  }

  /** Reloads the event in a transaction, applies `change`, saves it and its outbox messages. */
  private save(eventId: string, change: (event: Event) => void): Promise<void> {
    return this.unitOfWork.run(async (tx) => {
      const event = await tx.events.findById(eventId);
      if (event === null) throw new EventNotFoundError(eventId);
      change(event);
      await tx.events.update(event);
      await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
    });
  }
}
