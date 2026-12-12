import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { CancellationPublisher } from './booking-cancelled-publisher.js';
import { sendProblem } from './problem.js';

const PROBLEM_BASE = '/problems';
const DAY_MS = 86_400_000;

interface Venue {
  id: string;
  venueManagerId: string;
  name: string;
  address: { street: string; postalCode: string; city: string };
  coordinates: { latitude: number; longitude: number };
  capacity: number;
  area: number;
  pricePerDay: string;
  type: string;
  images: string[];
  equipment: string[];
  rooms: { name: string; capacity: number }[];
  listed: boolean;
  roomCount: number;
  rating?: number;
}

interface Booking {
  id: string;
  eventId: string;
  promoterId: string;
  venueId: string;
  firstDay: string;
  lastDay: string;
  amount: string;
}

const MANAGER_ID = '99999999-9999-4999-8999-999999999999';

export const SEEDED_VENUES: readonly Venue[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    venueManagerId: MANAGER_ID,
    name: 'Coliseu do Porto',
    address: { street: 'Rua de Passos Manuel 137', postalCode: '4000-385', city: 'Porto' },
    coordinates: { latitude: 41.1469, longitude: -8.6058 },
    capacity: 500,
    area: 1200,
    pricePerDay: '800.00',
    type: 'auditorium',
    images: [],
    equipment: ['PA system', 'Stage lighting'],
    rooms: [{ name: 'Main hall', capacity: 500 }],
    listed: true,
    roomCount: 1,
    rating: 4.5,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    venueManagerId: MANAGER_ID,
    name: 'Altice Arena',
    address: { street: 'Rossio dos Olivais', postalCode: '1990-231', city: 'Lisbon' },
    coordinates: { latitude: 38.7684, longitude: -9.0944 },
    capacity: 2000,
    area: 9000,
    pricePerDay: '4500.00',
    type: 'pavilion',
    images: [],
    equipment: ['PA system', 'Stage lighting', 'Video wall'],
    rooms: [{ name: 'Arena', capacity: 2000 }],
    listed: true,
    roomCount: 1,
    rating: 4.1,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    venueManagerId: MANAGER_ID,
    name: 'Hard Club',
    address: { street: 'Praca do Infante Dom Henrique', postalCode: '4050-297', city: 'Porto' },
    coordinates: { latitude: 41.1406, longitude: -8.6153 },
    capacity: 50,
    area: 180,
    pricePerDay: '250.00',
    type: 'other',
    images: [],
    equipment: ['PA system'],
    rooms: [{ name: 'Club room', capacity: 50 }],
    listed: true,
    roomCount: 1,
  },
];

const day = z.iso.date();
const today = () => new Date().toISOString().slice(0, 10);
const countDays = (firstDay: string, lastDay: string) =>
  Math.round((Date.parse(lastDay) - Date.parse(firstDay)) / DAY_MS) + 1;
const bookingBody = z
  .object({
    eventId: z.string().min(1),
    promoterId: z.string().min(1),
    venueId: z.string().min(1),
    firstDay: day,
    lastDay: day,
    replacesBookingId: z.string().min(1).optional(),
  })
  .refine((b) => b.firstDay <= b.lastDay, { message: 'lastDay must not be before firstDay' });

/** Group 5 (Places): venues are fixed, bookings live in memory for the life of the router. */
export function placesRouter(cancellations?: CancellationPublisher): Router {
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
          (city === undefined || v.address.city.toLowerCase() === city) &&
          (Number.isNaN(min) || v.capacity >= min),
      ),
    );
  });

  router.get('/venues/:venueId', (req, res) => {
    const venue = SEEDED_VENUES.find((v) => v.id === req.params.venueId);
    if (!venue) return refuse(res, 404, 'not-found', 'No such venue');
    res.json(venue);
  });

  router.post('/bookings', (req, res) => {
    const parsed = bookingBody.safeParse(req.body);
    if (!parsed.success) return refuse(res, 400, 'invalid-body', parsed.error.message);
    const { eventId, promoterId, venueId, firstDay, lastDay, replacesBookingId } = parsed.data;

    const venue = SEEDED_VENUES.find((v) => v.id === venueId);
    if (!venue) return refuse(res, 422, 'unknown-venue', `Unknown venue ${venueId}`);
    if (replacesBookingId !== undefined && !bookings.has(replacesBookingId)) {
      return refuse(res, 422, 'unknown-booking', `Unknown booking ${replacesBookingId}`);
    }
    const live = [...bookings.values()];
    if (replacesBookingId === undefined && live.some((b) => b.eventId === eventId)) {
      return refuse(res, 409, 'event-already-booked', `Event ${eventId} already has a booking`);
    }
    const clash = live.some(
      (b) =>
        b.id !== replacesBookingId &&
        b.venueId === venueId &&
        b.firstDay <= lastDay &&
        firstDay <= b.lastDay,
    );
    if (clash) return refuse(res, 409, 'days-taken', 'The venue is taken on those days');

    if (replacesBookingId !== undefined) bookings.delete(replacesBookingId);
    const booking: Booking = {
      id: randomUUID(),
      eventId,
      promoterId,
      venueId,
      firstDay,
      lastDay,
      amount: (countDays(firstDay, lastDay) * Number(venue.pricePerDay)).toFixed(2),
    };
    bookings.set(booking.id, booking);
    res.status(201).json(booking);
  });

  router.get('/bookings', (req, res) => {
    const eventId = req.query.eventId;
    res.json([...bookings.values()].filter((b) => b.eventId === eventId).slice(0, 1));
  });

  router.delete('/bookings/:bookingId', (req, res) => {
    const booking = bookings.get(String(req.params.bookingId));
    if (!booking) return refuse(res, 404, 'not-found', 'No such booking');
    if (booking.lastDay < today()) {
      return refuse(res, 409, 'booking-ended', `Booking ${booking.id} has ended`);
    }
    bookings.delete(booking.id);
    res.status(204).end();
  });

  const cancelBody = z.object({
    promoterId: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
  });

  // Dev-only: Group 5 cancelling a booking, so the event service's consumer can be demoed.
  router.post('/__mock/bookings/:bookingId/cancel', async (req, res) => {
    const parsed = cancelBody.safeParse(req.body ?? {});
    if (!parsed.success) return refuse(res, 400, 'invalid-body', parsed.error.message);
    const booking = bookings.get(String(req.params.bookingId));
    if (!booking) return refuse(res, 404, 'not-found', 'No such booking');
    if (!cancellations) {
      return refuse(res, 503, 'broker-not-configured', 'Set MOCK_BROKER_URL to publish messages');
    }
    const message = {
      messageId: randomUUID(),
      type: 'BookingCancelled',
      occurredAt: new Date().toISOString(),
      schemaVersion: 1,
      payload: {
        bookingId: booking.id,
        eventId: booking.eventId,
        promoterId: parsed.data.promoterId ?? booking.promoterId,
        venueId: booking.venueId,
        cancelledBy: 'venue-manager',
        ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
      },
    };
    await cancellations.publish(message);
    bookings.delete(booking.id);
    res.status(202).json(message);
  });

  return router;
}
