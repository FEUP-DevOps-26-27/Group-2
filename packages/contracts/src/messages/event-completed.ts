import { z } from 'zod';
import { id, isoDate, messageSchema } from './fields.js';

/** Group 1 (Reviews) opens reviews. */
export const eventCompletedPayloadSchema = z.object({ eventId: id, completedAt: isoDate });
export const eventCompletedMessageSchema = messageSchema(
  'EventCompleted',
  eventCompletedPayloadSchema,
);
export type EventCompletedPayload = z.infer<typeof eventCompletedPayloadSchema>;
export type EventCompletedMessage = z.infer<typeof eventCompletedMessageSchema>;
