import { z } from 'zod';
import { messageHeaderSchema } from '../header.js';

// Who owns each contract: for the messages we publish we are upstream, so our spec (§4.2) is the
// contract and consumers (Groups 1, 3, 5) adapt to it. For BookingCancelled we are downstream of
// Group 5 and follow their spec. Ids are strings and dates ISO 8601 (Group 5's conventions, §4.4).

/** Ids are non-empty strings: ours are UUIDs, other groups' formats are not verified yet. */
export const id = z.string().min(1);
export const isoDate = z.iso.datetime();
export const eventCategory = z.enum(['MUSIC', 'THEATER', 'SPORTS', 'CONFERENCE', 'OTHER']);

/** Header + a literal `type` + `payload`. */
export function messageSchema<T extends string, P extends z.ZodObject>(type: T, payload: P) {
  return messageHeaderSchema.extend({ type: z.literal(type), payload });
}
