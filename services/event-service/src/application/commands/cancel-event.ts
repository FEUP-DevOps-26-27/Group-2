import { EventNotFoundError } from '../../domain/errors.js';
import { CancellationReason } from '../../domain/event-lifecycle.js';
import type { IntegrationEventMapper } from '../integration-events.js';
import type { UnitOfWork } from '../ports.js';

/**
 * cancelEvent (spec §2.3): transitions a PUBLISHED event to CANCELLED and writes EventCancelled
 * to the outbox in the same transaction. No call to Group 5: Places consumes EventCancelled.
 */
export class CancelEvent {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly integrationEvents: IntegrationEventMapper,
  ) {}

  async execute(eventId: string, userId: string, reason: string): Promise<void> {
    const cancellationReason = CancellationReason.of(reason);
    await this.unitOfWork.run(async (tx) => {
      const event = await tx.events.findById(eventId);
      if (event === null) throw new EventNotFoundError(eventId);
      event.assertOwnedBy(userId);
      event.cancel(cancellationReason);
      await tx.events.update(event);
      await tx.outbox.add(this.integrationEvents.toOutboxMessages(event.pullDomainEvents()));
    });
  }
}
