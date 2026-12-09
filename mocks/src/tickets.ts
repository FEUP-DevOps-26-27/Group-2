import { Router } from 'express';
import { z } from 'zod';
import { sendProblem } from './problem.js';

const body = z.object({ taken: z.number().int().nonnegative() });

/**
 * Group 3 (Tickets): tickets taken (sold - returned + held) per event. Like Group 3, it answers 404
 * for an event it has no record of (confirmed 2026-12-09), which our client reads as 0 taken.
 */
export function ticketsRouter(): Router {
  const taken = new Map<string, number>();
  const router = Router();

  router.get('/ticketing/events/:eventId/sales', (req, res) => {
    const eventId = String(req.params.eventId);
    const count = taken.get(eventId);
    if (count === undefined) {
      sendProblem(
        res,
        404,
        'https://tickets.mock/problems',
        'event-not-found',
        'Event not found',
        `No sales record for event ${eventId}`,
      );
      return;
    }
    res.json({ eventId, maxTickets: null, taken: count, ticketTypes: [] });
  });

  router.put('/__mock/tickets-taken/:eventId', (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) {
      sendProblem(
        res,
        400,
        'https://tickets.mock/problems',
        'invalid-body',
        'Invalid body',
        parsed.error.message,
      );
      return;
    }
    const eventId = String(req.params.eventId);
    taken.set(eventId, parsed.data.taken);
    res.json({ eventId, taken: parsed.data.taken });
  });

  return router;
}
