import type { IntegrationEventMapper } from '../integration-events.js';
import type { UnitOfWork } from '../ports.js';

export type CompleteEventResult = 'completed' | 'skipped';

/**
 * completeEvent, run by the Event Ends job for one event: PUBLISHED → COMPLETED, writing
 * EventCompleted to the outbox in the same transaction.
 *
 * The event is reloaded inside the transaction. If it is gone or no longer due (another run or an
 * edit got there first) nothing is changed and the result is `'skipped'`.
 */
export class CompleteEvent {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
  ) {}

  execute(eventId: string, now: Date): Promise<CompleteEventResult> {
    return this.unitOfWork.run(async (tx) => {
      const event = await tx.events.findById(eventId);
      if (event === null || !event.isDueForCompletion(now)) return 'skipped';
      event.complete(now);
      await tx.events.update(event);
      await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
      return 'completed';
    });
  }
}
