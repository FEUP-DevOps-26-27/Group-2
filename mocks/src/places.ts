import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { sendProblem } from './problem.js';

const PROBLEM_BASE = 'https://places.mock/problems';

interface Venue {
  venueId: string;
  name: string;
  city: string;
  capacity: number;
  rating?: number;
}

interface Booking {
  bookingId: string;
  venueId: string;
  eventId: string;
  firstDay: string;
  lastDay: string;
}

export const SEEDED_VENUES: readonly Venue[] = [
  {
    venueId: '11111111-1111-4111-8111-111111111111',
    name: 'Coliseu do Porto',
    city: 'Porto',
    capacity: 500,
    rating: 4.5,
  },
  {
    venueId: '22222222-2222-4222-8222-222222222222',
    name: 'Altice Arena',
    city: 'Lisbon',
    capacity: 2000,
    rating: 4.1,
  },
  {
    venueId: '33333333-3333-4333-8333-333333333333',
    name: 'Hard Club',
    city: 'Porto',
    capacity: 50,
  },
];

const day = z.iso.date();
const bookingBody = z
  .object({
    venueId: z.string().min(1),
    eventId: z.string().min(1),
    firstDay: day,
    lastDay: day,
    replacesBookingId: z.string().min(1).optional(),
  })
  .refine((b) => b.firstDay <= b.lastDay, { message: 'lastDay must not be before firstDay' });

/** Group 5 (Places): venues are fixed, bookings live in memory for the life of the router. */
export function placesRouter(): Router {
  const bookings = new Map<string, Booking>();
  const router = Router();
  const refuse = (res: Response, status: number, code: string, detail: string) =>
    sendProblem(res, status, PROBLEM_BASE, code, code, detail);

  router.get('/venues', (req, res) => {
    const city = typeof req.query.city === 'string' ? req.query.city.toLowerCase() : undefined;
    const min = Number(req.query.minCapacity);
    res.json(
      SEEDED_VENUES.filter(
        (v) =>
          (city === undefined || v.city.toLowerCase() === city) &&
          (Number.isNaN(min) || v.capacity >= min),
      ),
    );
  });

  router.get('/venues/:venueId', (req, res) => {
    const venue = SEEDED_VENUES.find((v) => v.venueId === req.params.venueId);
    if (!venue) return refuse(res, 404, 'not-found', 'No such venue');
    res.json(venue);
  });

  router.post('/bookings', (req, res) => {
    const parsed = bookingBody.safeParse(req.body);
    if (!parsed.success) return refuse(res, 400, 'invalid-body', parsed.error.message);
    const { venueId, eventId, firstDay, lastDay, replacesBookingId } = parsed.data;

    if (!SEEDED_VENUES.some((v) => v.venueId === venueId)) {
      return refuse(res, 422, 'unknown-venue', `Unknown venue ${venueId}`);
    }
    if (replacesBookingId !== undefined && !bookings.has(replacesBookingId)) {
      return refuse(res, 422, 'unknown-booking', `Unknown booking ${replacesBookingId}`);
    }
    const live = [...bookings.values()];
    if (replacesBookingId === undefined && live.some((b) => b.eventId === eventId)) {
      return refuse(res, 409, 'event-already-booked', `Event ${eventId} already has a booking`);
    }
    const clash = live.some(
      (b) =>
        b.bookingId !== replacesBookingId &&
        b.venueId === venueId &&
        b.firstDay <= lastDay &&
        firstDay <= b.lastDay,
    );
    if (clash) return refuse(res, 409, 'days-taken', 'The venue is taken on those days');

    if (replacesBookingId !== undefined) bookings.delete(replacesBookingId);
    const booking: Booking = { bookingId: randomUUID(), venueId, eventId, firstDay, lastDay };
    bookings.set(booking.bookingId, booking);
    res.status(201).json(booking);
  });

  router.get('/bookings', (req, res) => {
    const eventId = req.query.eventId;
    res.json([...bookings.values()].filter((b) => b.eventId === eventId).slice(0, 1));
  });

  router.delete('/bookings/:bookingId', (req, res) => {
    if (!bookings.delete(String(req.params.bookingId))) {
      return refuse(res, 404, 'not-found', 'No such booking');
    }
    res.status(204).end();
  });

  return router;
}
