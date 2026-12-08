import { z } from 'zod';

/**
 * Common header of every broker message (spec §4.2).
 *
 * The spec spells the timestamp `occuredAt`; that typo is fixed to `occurredAt`, as agreed with
 * Group 1 (2026-12-08). Group 5 fixes it in BookingCancelled too, so one header serves both ways.
 */
export const messageHeaderSchema = z.object({
  messageId: z.uuid(),
  type: z.string().min(1),
  occurredAt: z.iso.datetime(),
  schemaVersion: z.number().int().positive(),
});

export type MessageHeader = z.infer<typeof messageHeaderSchema>;
