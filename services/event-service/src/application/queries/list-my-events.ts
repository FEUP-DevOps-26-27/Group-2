import type { EventStatus } from '../../domain/event-lifecycle.js';
import type { PlaceCopyRefresh } from '../place-copy-refresh.js';
import type { EventRepository, Page, PageResult } from '../ports.js';
import { toEventView, type EventView } from './event-view.js';

/**
 * listMyEvents (spec §2.2): returns the authenticated promoter's own events, optionally filtered
 * by status, refreshing each booked place's name and city from Places (with stored-copy fallback).
 */
export class ListMyEvents {
  constructor(
    private readonly events: EventRepository,
    private readonly placeCopyRefresh: PlaceCopyRefresh,
  ) {}

  async execute(
    promoterId: string,
    status: EventStatus | undefined,
    page: Page,
  ): Promise<PageResult<EventView>> {
    const result = await this.events.listByPromoter(promoterId, status, page);
    const refreshed = await this.placeCopyRefresh.refreshAll(result.items);
    return { ...result, items: refreshed.map(toEventView) };
  }
}
