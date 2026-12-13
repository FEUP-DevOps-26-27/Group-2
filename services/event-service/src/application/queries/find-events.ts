import type { EventRepository, EventSearchFilters, Page, PageResult } from '../ports.js';
import { toEventView, type EventView } from './event-view.js';

/**
 * findEvents (spec §2.2): public catalogue of PUBLISHED events, filtered by category, city, and
 * start date range. No dependency on any external service.
 */
export class FindEvents {
  constructor(private readonly events: EventRepository) {}

  async execute(filters: EventSearchFilters, page: Page): Promise<PageResult<EventView>> {
    const result = await this.events.search(filters, page);
    return { ...result, items: result.items.map(toEventView) };
  }
}
