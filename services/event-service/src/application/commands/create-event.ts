import { randomUUID } from 'node:crypto';
import { EventDetails, type EventDetailsInput } from '../../domain/event-details.js';
import { EventSchedule } from '../../domain/event-schedule.js';
import { Event } from '../../domain/event.js';
import { NotAPromoterError } from '../../domain/errors.js';
import type { PromoterClient, UnitOfWork } from '../ports.js';

export interface CreateEventInput extends EventDetailsInput {
  startDateTime: Date;
  endDateTime: Date;
}

/**
 * createEvent (spec §2.3): a DRAFT owned by the caller, without a place.
 *
 * Order: the event data is checked first (400, no remote call), then the Promoter service confirms
 * the caller is a promoter (403 if not, 503 if it cannot be reached), then the event is saved.
 */
export class CreateEvent {
  constructor(
    private readonly promoters: PromoterClient,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async execute(userId: string, input: CreateEventInput): Promise<{ eventId: string }> {
    const details = EventDetails.create(input);
    const schedule = EventSchedule.create(input.startDateTime, input.endDateTime);
    const event = Event.create({
      eventId: randomUUID(),
      promoterId: userId,
      details,
      schedule,
      now: this.clock(),
    });

    if (!(await this.promoters.isPromoter(userId))) throw new NotAPromoterError();

    await this.unitOfWork.run((tx) => tx.events.add(event));
    return { eventId: event.eventId };
  }
}
