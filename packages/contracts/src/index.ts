export * from './header.js';

// Messages to add, one file each (recommended), each exporting a Zod schema + inferred type
// that embeds `messageHeaderSchema`:
//   Published:  EventPublished, EventPostponed, EventPlaceChanged, EventCancelled, EventCompleted
//   Consumed:   BookingCancelled
