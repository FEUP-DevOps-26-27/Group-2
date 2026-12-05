import { BookingCancellation } from '../../domain/place.js';
import type { BookingCancelledOutcome } from '../../domain/event.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { UnitOfWork } from '../ports.js';

export interface BookingCancelledInput {
  /** Id of the consumed message, used to ignore duplicate deliveries. */
  messageId: string;
  bookingId: string;
  cancelledBy: string;
}

export type HandleBookingCancelledResult =
  BookingCancelledOutcome | 'duplicate' | 'unknown-booking';

/**
 * Consumes BookingCancelled from Group 5 (spec §4.2). Idempotent: the message id is recorded in
 * the same transaction as the change, so a redelivery does nothing. A booking id that matches no
 * event is recorded too, so its redelivery is a duplicate.
 */
export class HandleBookingCancelled {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
  ) {}

  execute(input: BookingCancelledInput): Promise<HandleBookingCancelledResult> {
    return this.unitOfWork.run(async (tx): Promise<HandleBookingCancelledResult> => {
      if (!(await tx.processedMessages.markProcessed(input.messageId))) return 'duplicate';
      const event = await tx.events.findByReservationId(input.bookingId);
      if (event === null) return 'unknown-booking';
      const outcome = event.handleBookingCancelled(
        BookingCancellation.of({ bookingId: input.bookingId, cancelledBy: input.cancelledBy }),
      );
      if (outcome !== 'ignored') {
        await tx.events.update(event);
        await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
      }
      return outcome;
    });
  }
}
