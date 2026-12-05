import { z } from 'zod';
import { messageHeaderSchema } from '../header.js';

// The spec (§4.2) fixes the field names. Types are our reading of it (ids as strings, dates as
// ISO 8601, Group 5's conventions per spec §4.4). TO CONFIRM with consumers (Groups 1, 3, 5).

/** Ids are non-empty strings: ours are UUIDs, other groups' formats are not verified yet. */
export const id = z.string().min(1);
export const isoDate = z.iso.datetime();
export const eventCategory = z.enum(['MUSIC', 'THEATER', 'SPORTS', 'CONFERENCE', 'OTHER']);

/** Header + a literal `type` + `payload`. */
export function messageSchema<T extends string, P extends z.ZodObject>(type: T, payload: P) {
  return messageHeaderSchema.extend({ type: z.literal(type), payload });
}
