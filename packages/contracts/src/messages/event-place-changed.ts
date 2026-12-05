import { z } from 'zod';
import { id, messageSchema } from './fields.js';

/** Group 3 informs buyers that the place changed. */
export const eventPlaceChangedPayloadSchema = z.object({
  eventId: id,
  previousPlaceId: id.nullable(),
  newPlaceId: id,
  newReservationId: id,
  placeName: z.string(),
  city: z.string(),
  maxTickets: z.number().int().positive(),
});
export const eventPlaceChangedMessageSchema = messageSchema(
  'EventPlaceChanged',
  eventPlaceChangedPayloadSchema,
);
export type EventPlaceChangedPayload = z.infer<typeof eventPlaceChangedPayloadSchema>;
export type EventPlaceChangedMessage = z.infer<typeof eventPlaceChangedMessageSchema>;
