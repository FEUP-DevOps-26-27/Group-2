import { z } from 'zod';
import { id, messageSchema } from './fields.js';

/**
 * A PUBLISHED event changed its title or maxTickets without a change of place (agreed with
 * Group 3 on 2026-12-09). Both fields always carry their current values, not only the one that
 * changed; Group 3 uses the header's occurredAt to ignore a message older than one it applied.
 */
export const eventUpdatedPayloadSchema = z.object({
  eventId: id,
  title: z.string(),
  maxTickets: z.number().int().positive(),
});
export const eventUpdatedMessageSchema = messageSchema('EventUpdated', eventUpdatedPayloadSchema);
export type EventUpdatedPayload = z.infer<typeof eventUpdatedPayloadSchema>;
export type EventUpdatedMessage = z.infer<typeof eventUpdatedMessageSchema>;
