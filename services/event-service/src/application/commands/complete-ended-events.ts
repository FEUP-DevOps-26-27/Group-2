import type { ApplicationLogger, EventRepository } from '../ports.js';
import type { CompleteEvent } from './complete-event.js';

export interface CompleteEndedEventsResult {
  completed: number;
  failed: number;
}

/**
 * The Event Ends job's use case: completes every PUBLISHED event whose end has passed, one
 * transaction per event. A failing event is logged and counted; the others still run, and the
 * failed one is found again by the next run.
 */
export class CompleteEndedEvents {
  static readonly BATCH_SIZE = 100;

  constructor(
    private readonly events: EventRepository,
    private readonly completeEvent: CompleteEvent,
    private readonly logger: ApplicationLogger,
  ) {}

  async run(now: Date): Promise<CompleteEndedEventsResult> {
    const due = await this.events.findEndedPublished(now, CompleteEndedEvents.BATCH_SIZE);
    const result: CompleteEndedEventsResult = { completed: 0, failed: 0 };
    for (const { eventId } of due) {
      try {
        if ((await this.completeEvent.execute(eventId, now)) === 'completed') result.completed += 1;
      } catch (err) {
        result.failed += 1;
        this.logger.error({ eventId, err }, 'Could not complete ended event');
      }
    }
    return result;
  }
}
