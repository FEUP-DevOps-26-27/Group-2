import { EventNotFoundError } from '../../domain/errors.js';
import type { PlaceCopyRefresh } from '../place-copy-refresh.js';
import type { EventRepository } from '../ports.js';
import { toEventView, type EventView } from './event-view.js';

/**
 * getEventDetails (spec §2.2): returns an event's details. DRAFTs are visible only to their owner
 * (404 otherwise). Owner reads refresh the stored place name and city from Places (falling back
 * to the stored copy if Places is down). Public reads never call Places.
 */
export class GetEventDetails {
  constructor(
    private readonly events: EventRepository,
    private readonly placeCopyRefresh: PlaceCopyRefresh,
  ) {}

  async execute(eventId: string, userId: string | undefined): Promise<EventView> {
    const event = await this.events.findById(eventId);
    if (event === null || !event.isVisibleTo(userId)) {
      throw new EventNotFoundError(eventId);
    }
    const result = event.isOwnedBy(userId) ? await this.placeCopyRefresh.refresh(event) : event;
    return toEventView(result);
  }
}
