import { randomUUID } from 'node:crypto';
import { Event, type EventSnapshot } from '../../src/domain/event.js';

/** A valid PUBLISHED event row; override any column. */
export function eventSnapshot(overrides: Partial<EventSnapshot> = {}): EventSnapshot {
  return {
    eventId: randomUUID(),
    promoterId: 'promoter-1',
    title: 'Concert',
    description: 'A concert',
    category: 'MUSIC',
    minAge: null,
    maxTickets: 100,
    status: 'PUBLISHED',
    placeId: 'venue-1',
    reservationId: randomUUID(),
    placeName: 'Coliseu',
    city: 'Porto',
    startDateTime: new Date('2027-01-10T20:00:00Z'),
    endDateTime: new Date('2027-01-10T23:00:00Z'),
    version: 0,
    ...overrides,
  };
}

export function anEvent(overrides: Partial<EventSnapshot> = {}): Event {
  return Event.fromSnapshot(eventSnapshot(overrides));
}

/** A DRAFT without a place. */
export function aDraft(overrides: Partial<EventSnapshot> = {}): Event {
  return anEvent({
    status: 'DRAFT',
    placeId: null,
    reservationId: null,
    placeName: null,
    city: null,
    ...overrides,
  });
}
