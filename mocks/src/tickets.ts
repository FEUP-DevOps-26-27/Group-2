import { Router } from 'express';
import { z } from 'zod';
import { sendProblem } from './problem.js';

const body = z.object({ taken: z.number().int().nonnegative() });

/** Group 3 (Tickets): tickets taken (sold - returned + held) per event, 0 until set. */
export function ticketsRouter(): Router {
  const taken = new Map<string, number>();
  const router = Router();

  router.get('/ticketing/events/:eventId/sales', (req, res) => {
    const eventId = String(req.params.eventId);
    res.json({ eventId, maxTickets: null, taken: taken.get(eventId) ?? 0, ticketTypes: [] });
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
