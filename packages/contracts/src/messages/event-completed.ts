import { z } from 'zod';
import { id, isoDate, messageSchema } from './fields.js';

/** Group 1 (Reviews) opens reviews of the event and of its place (placeId, asked by Group 1). */
export const eventCompletedPayloadSchema = z.object({
  eventId: id,
  placeId: id,
  completedAt: isoDate,
});
export const eventCompletedMessageSchema = messageSchema(
  'EventCompleted',
  eventCompletedPayloadSchema,
);
export type EventCompletedPayload = z.infer<typeof eventCompletedPayloadSchema>;
export type EventCompletedMessage = z.infer<typeof eventCompletedMessageSchema>;
