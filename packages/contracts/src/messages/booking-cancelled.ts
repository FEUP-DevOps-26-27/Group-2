import { z } from 'zod';
import { id, messageSchema } from './fields.js';

/** Consumed from Group 5 (Places), exchange `places`. Matched by bookingId, not eventId. `reason` is absent when none was given. */
export const bookingCancelledPayloadSchema = z.object({
  bookingId: id,
  eventId: id,
  promoterId: id,
  venueId: id,
  cancelledBy: z.string().min(1),
  reason: z.string().optional(),
});
export const bookingCancelledMessageSchema = messageSchema(
  'BookingCancelled',
  bookingCancelledPayloadSchema,
);
export type BookingCancelledPayload = z.infer<typeof bookingCancelledPayloadSchema>;
export type BookingCancelledMessage = z.infer<typeof bookingCancelledMessageSchema>;
