/**
 * Broker exchanges (spec §4.2): we publish on `events`; Group 5 (Places) publishes on `places`.
 * TO CONFIRM with Group 4 (broker): exchange type and who declares the exchanges (Q1).
 */
export const EXCHANGES = { events: 'events', places: 'places' } as const;

/** Message types. The routing key of each message is its type (spec §4.2). */
export const MESSAGE_TYPES = {
  EventPublished: 'EventPublished',
  EventPostponed: 'EventPostponed',
  EventPlaceChanged: 'EventPlaceChanged',
  EventUpdated: 'EventUpdated',
  EventCancelled: 'EventCancelled',
  EventCompleted: 'EventCompleted',
  BookingCancelled: 'BookingCancelled',
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

// Names shared with other groups. Fixed by our spec (we are upstream of Groups 1 and 3) or by
// Group 5's (we are downstream of them). The broker setup is to confirm with Group 4.

/**
 * `X-Service-Name` values. `events` is ours, sent to Group 5 (spec §4.4).
 * `tickets` (Group 3) and `reviews` (Group 1) are the callers allowed on service-only routes;
 * our spec names the services but not the header values, so these are ours to define.
 */
export const SERVICE_NAMES = { events: 'events', tickets: 'tickets', reviews: 'reviews' } as const;
