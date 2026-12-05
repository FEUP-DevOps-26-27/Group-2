/** Broker exchanges (spec §4.2): we publish on `events`; Group 5 (Places) publishes on `places`. */
export const EXCHANGES = { events: 'events', places: 'places' } as const;

/** Message types. The routing key of each message is its type (spec §4.2). */
export const MESSAGE_TYPES = {
  EventPublished: 'EventPublished',
  EventPostponed: 'EventPostponed',
  EventPlaceChanged: 'EventPlaceChanged',
  EventCancelled: 'EventCancelled',
  EventCompleted: 'EventCompleted',
  BookingCancelled: 'BookingCancelled',
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

// Names shared with other groups. Fixed by the spec unless marked TO CONFIRM: those were
// assumed by us and must be confirmed with the group named before integration.

/**
 * `X-Service-Name` values. `events` is ours, sent to Group 5 (spec §4.4).
 * TO CONFIRM (Q6): `tickets` (Group 3) and `reviews` (Group 1), the callers allowed on
 * service-only routes.
 */
export const SERVICE_NAMES = { events: 'events', tickets: 'tickets', reviews: 'reviews' } as const;
