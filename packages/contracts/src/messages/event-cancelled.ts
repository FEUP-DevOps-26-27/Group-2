import { z } from 'zod';
import { id, messageSchema } from './fields.js';

/** Group 3 refunds; Group 5 cancels the booking. `reason` is VENUE_CANCELLED when Group 5 cancelled it. */
export const eventCancelledPayloadSchema = z.object({
  eventId: id,
  reason: z.string().min(1),
  reservationId: id.nullable(),
});
export const eventCancelledMessageSchema = messageSchema(
  'EventCancelled',
  eventCancelledPayloadSchema,
);
export type EventCancelledPayload = z.infer<typeof eventCancelledPayloadSchema>;
export type EventCancelledMessage = z.infer<typeof eventCancelledMessageSchema>;
