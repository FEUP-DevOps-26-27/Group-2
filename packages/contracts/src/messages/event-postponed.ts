import { z } from 'zod';
import { id, isoDate, messageSchema } from './fields.js';

/** Group 3 updates the date of existing tickets. `reservationId` is new if a Rebooking was made. */
export const eventPostponedPayloadSchema = z.object({
  eventId: id,
  reservationId: id,
  previousStartDateTime: isoDate,
  previousEndDateTime: isoDate,
  newStartDateTime: isoDate,
  newEndDateTime: isoDate,
});
export const eventPostponedMessageSchema = messageSchema(
  'EventPostponed',
  eventPostponedPayloadSchema,
);
export type EventPostponedPayload = z.infer<typeof eventPostponedPayloadSchema>;
export type EventPostponedMessage = z.infer<typeof eventPostponedMessageSchema>;
