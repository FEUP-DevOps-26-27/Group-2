import { z } from 'zod';
import { eventCategory, id, isoDate, messageSchema } from './fields.js';

/** Group 3 (Tickets & Billing) creates ticket offers, up to maxTickets. */
export const eventPublishedPayloadSchema = z.object({
  eventId: id,
  promoterId: id,
  title: z.string().min(1),
  category: eventCategory,
  minAge: z.number().int().min(0).nullable(),
  maxTickets: z.number().int().positive(),
  placeId: id,
  reservationId: id,
  startDateTime: isoDate,
  endDateTime: isoDate,
});
export const eventPublishedMessageSchema = messageSchema(
  'EventPublished',
  eventPublishedPayloadSchema,
);
export type EventPublishedPayload = z.infer<typeof eventPublishedPayloadSchema>;
export type EventPublishedMessage = z.infer<typeof eventPublishedMessageSchema>;
