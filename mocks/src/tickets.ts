import { Router } from 'express';
import { z } from 'zod';
import { sendProblem } from './problem.js';

const body = z.object({ ticketsSold: z.number().int().nonnegative() });

/** Group 3 (Tickets): sold-ticket count per event, 0 until set. */
export function ticketsRouter(): Router {
  const sold = new Map<string, number>();
  const router = Router();

  router.get('/events/:eventId/tickets-sold', (req, res) => {
    const eventId = String(req.params.eventId);
    res.json({ eventId, ticketsSold: sold.get(eventId) ?? 0 });
  });

  router.put('/__mock/tickets-sold/:eventId', (req, res) => {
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
    sold.set(eventId, parsed.data.ticketsSold);
    res.json({ eventId, ticketsSold: parsed.data.ticketsSold });
  });

  return router;
}
