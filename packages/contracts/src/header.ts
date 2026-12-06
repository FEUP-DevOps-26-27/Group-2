import { z } from 'zod';

/**
 * Common header of every broker message (spec §4.2).
 *
 * Field names follow the spec to the letter, because Groups 1, 3 and 5 code against it:
 * the timestamp is `occuredAt` (sic). Renaming it to `occurredAt` needs their agreement (Q5).
 */
export const messageHeaderSchema = z.object({
  messageId: z.uuid(),
  type: z.string().min(1),
  occuredAt: z.iso.datetime(),
  schemaVersion: z.number().int().positive(),
});

export type MessageHeader = z.infer<typeof messageHeaderSchema>;
