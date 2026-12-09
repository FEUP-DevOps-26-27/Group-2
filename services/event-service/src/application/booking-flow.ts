import type { BookingDays } from '../domain/event-schedule.js';
import type { ApplicationLogger, PlacesClient } from './ports.js';

export interface BookingRequest {
  eventId: string;
  promoterId: string;
  venueId: string;
  days: BookingDays;
  /** The booking the event holds now; null for the first booking (bookPlace). */
  currentReservationId: string | null;
}

/**
 * The Booking/Rebooking flow shared by bookPlace, updateEvent and postponeEvent (spec §4.3).
 *
 * It asks Places (Group 5) for a booking, then runs the command's `save`. Two rules for callers:
 *
 * 1. Check capacity and tickets sold in the command BEFORE calling `bookAndSave`. A failed check
 *    must give 409 before any booking is requested.
 * 2. `save` must be repeatable. It runs `unitOfWork.run(...)`, reloads the event, applies the
 *    domain method with the given reservation id and writes the outbox. A Rebooking may call it
 *    up to `MAX_SAVE_ATTEMPTS` times, so it must not capture a stale event.
 *
 * Failure handling:
 * - Places refuses or is unavailable: the error propagates; nothing was saved or compensated.
 * - First booking, save fails: the new booking is cancelled (compensation), the save error is rethrown.
 * - Rebooking, save fails: Places already replaced the old booking, so it is never cancelled. The
 *   save is retried with the booking id Places reports; after the last attempt the error is rethrown.
 *
 * @example
 * // In a command (e.g. bookPlace): `places`, `unitOfWork`, `integrationEvents`
 * // (IntegrationEventMapper) and `logger` are the command's dependencies.
 * const flow = new BookingFlow(places, logger);
 * const venue = await places.getVenue(venueId);
 * // capacity and tickets checks first, then:
 * const saved = await flow.bookAndSave(
 *   { eventId, promoterId, venueId, days: BookingDays.between(start, end), currentReservationId: loaded.reservationId },
 *   (reservationId) =>
 *     unitOfWork.run(async (tx) => {
 *       const fresh = await tx.events.findById(eventId);
 *       if (fresh === null) throw new EventNotFoundError(eventId);
 *       fresh.bookPlace(venue, reservationId); // domain method of the command
 *       await tx.events.update(fresh);
 *       await tx.outbox.add(integrationEvents.toOutboxMessages(fresh.pullDomainEvents()));
 *       return fresh;
 *     }),
 * );
 */
export class BookingFlow {
  static readonly MAX_SAVE_ATTEMPTS = 3;

  constructor(
    private readonly places: PlacesClient,
    private readonly logger: ApplicationLogger,
  ) {}

  /** Books (or rebooks) with Group 5, then calls `save(bookingId)`; returns what `save` returns. */
  async bookAndSave<T>(
    request: BookingRequest,
    save: (reservationId: string) => Promise<T>,
  ): Promise<T> {
    const { eventId, promoterId, venueId, days, currentReservationId } = request;
    const bookingId = await this.places.book({
      eventId,
      promoterId,
      venueId,
      days,
      replacesBookingId: currentReservationId ?? undefined,
    });

    return currentReservationId === null
      ? this.saveOrCompensate(eventId, bookingId, save)
      : this.saveWithRetry(eventId, bookingId, save);
  }

  private async saveOrCompensate<T>(
    eventId: string,
    bookingId: string,
    save: (reservationId: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await save(bookingId);
    } catch (err) {
      try {
        await this.places.cancelBooking(bookingId);
      } catch (compensationError) {
        this.logger.error(
          { eventId, bookingId, err: compensationError },
          'compensation failed: orphan booking at Group 5',
        );
      }
      throw err;
    }
  }

  private async saveWithRetry<T>(
    eventId: string,
    bookingId: string,
    save: (reservationId: string) => Promise<T>,
  ): Promise<T> {
    let id = bookingId;
    for (let attempt = 1; ; attempt++) {
      try {
        return await save(id);
      } catch (err) {
        if (attempt >= BookingFlow.MAX_SAVE_ATTEMPTS) {
          this.logger.error(
            { eventId, bookingId: id, err },
            'rebooking accepted by Group 5 but not saved',
          );
          throw err;
        }
        this.logger.warn(
          { eventId, bookingId: id, attempt, err },
          'rebooking save failed; retrying',
        );
        id = await this.currentBookingIdOr(eventId, id);
      }
    }
  }

  /** The booking id Group 5 reports for the event; `fallback` if the lookup fails or finds none. */
  private async currentBookingIdOr(eventId: string, fallback: string): Promise<string> {
    try {
      return (await this.places.findCurrentBooking(eventId))?.bookingId ?? fallback;
    } catch {
      return fallback;
    }
  }
}
