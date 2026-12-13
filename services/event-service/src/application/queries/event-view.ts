import type { EventCategoryValue } from '../../domain/event-details.js';
import type { EventStatus } from '../../domain/event-lifecycle.js';
import type { Event } from '../../domain/event.js';

export interface EventView {
  eventId: string;
  promoterId: string;
  title: string;
  description: string;
  category: EventCategoryValue;
  minAge: number | null;
  maxTickets: number;
  status: EventStatus;
  placeId: string | null;
  placeName: string | null;
  city: string | null;
  startDateTime: string;
  endDateTime: string;
}

export function toEventView(event: Event): EventView {
  const s = event.toSnapshot();
  return {
    eventId: s.eventId,
    promoterId: s.promoterId,
    title: s.title,
    description: s.description,
    category: s.category,
    minAge: s.minAge,
    maxTickets: s.maxTickets,
    status: s.status,
    placeId: s.placeId,
    placeName: s.placeName,
    city: s.city,
    startDateTime: s.startDateTime.toISOString(),
    endDateTime: s.endDateTime.toISOString(),
  };
}
