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

/**
 * `X-Service-Name` values. `events` is ours (sent to Group 5). `tickets` (Group 3) and `reviews`
 * (Group 1) are the callers allowed on service-only routes; still to confirm with them (Q6).
 */
export const SERVICE_NAMES = { events: 'events', tickets: 'tickets', reviews: 'reviews' } as const;
