import { z } from 'zod';

/**
 * Common header of every broker message (spec §4.2).
 *
 * NOTE: the spec spells the timestamp `occuredAt` (typo). We use `occurredAt`
 * pending agreement with Groups 1, 3 and 5 (open question Q5).
 */
export const messageHeaderSchema = z.object({
  messageId: z.uuid(),
  type: z.string().min(1),
  occurredAt: z.iso.datetime(),
  schemaVersion: z.number().int().positive(),
});

export type MessageHeader = z.infer<typeof messageHeaderSchema>;
