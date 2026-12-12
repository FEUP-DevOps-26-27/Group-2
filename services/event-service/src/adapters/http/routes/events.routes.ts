import { z } from 'zod';
import type { BookPlace } from '../../../application/commands/book-place.js';
import type { FindEvents } from '../../../application/queries/find-events.js';
import type { RequestPlaces } from '../../../application/queries/request-places.js';
import type { EventCategoryValue } from '../../../domain/event-details.js';
import { EVENT_STATUSES } from '../../../domain/event-lifecycle.js';
import { identity } from '../auth.js';
import { bind, defineRoute, jsonResponse, problemResponse, type BoundRoute } from '../route.js';
import { queryInteger } from '../validate.js';

const eventParams = z.object({ eventId: z.uuid() });

const placeOptionSchema = z.object({
  placeId: z.string(),
  name: z.string(),
  city: z.string(),
  capacity: z.int(),
  rating: z.number().nullable().describe('Average rating as Places reports it; null if none.'),
});

const bookedPlaceSchema = z.object({
  eventId: z.string(),
  placeId: z.string(),
  reservationId: z.string(),
  placeName: z.string(),
  city: z.string(),
});

const eventSchema = z
  .object({
    eventId: z.string(),
    promoterId: z.string(),
    title: z.string(),
    description: z.string(),
    category: z.enum([
      'MUSIC',
      'THEATER',
      'SPORTS',
      'CONFERENCE',
      'OTHER',
    ] as const satisfies readonly EventCategoryValue[]),
    minAge: z.int().nullable(),
    maxTickets: z.int(),
    status: z.enum(EVENT_STATUSES),
    placeId: z.string().nullable(),
    placeName: z.string().nullable(),
    city: z.string().nullable(),
    startDateTime: z.string(),
    endDateTime: z.string(),
  })
  .meta({ id: 'Event' });

const eventPageSchema = z.object({
  items: z.array(eventSchema),
  total: z.int().nonnegative(),
  page: z.int().min(1),
  limit: z.int().min(1),
});

export const requestPlacesRoute = defineRoute({
  operationId: 'requestPlaces',
  method: 'get',
  path: '/events/:eventId/places',
  summary: 'Places the owner can book for a DRAFT event',
  description:
    'Asks Places (Group 5) for venues free on the event days (Europe/Lisbon) with capacity >= maxTickets, optionally in one city. Owner only, DRAFT only.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: {
    params: eventParams,
    query: z.object({ city: z.string().trim().min(1).optional() }),
  },
  responses: {
    200: jsonResponse(z.array(placeOptionSchema), 'The eligible places (possibly empty).'),
    400: problemResponse('Invalid event id or query.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse('The event is not a DRAFT.'),
    503: problemResponse('Places is unavailable.'),
  },
});

export const bookPlaceRoute = defineRoute({
  operationId: 'bookPlace',
  method: 'put',
  path: '/events/:eventId/place',
  summary: 'Book a place for a DRAFT event',
  description:
    'Books the place with Places (Group 5) for the event days. Replaces a previous booking (Rebooking). Owner only, DRAFT only. 409 if the place holds fewer people than maxTickets or Places refuses with a conflict.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: {
    params: eventParams,
    body: z.object({ placeId: z.uuid() }),
  },
  responses: {
    200: jsonResponse(bookedPlaceSchema, 'The event now holds this place and booking.'),
    400: problemResponse('Invalid event id or body.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse(
      'The event is not a DRAFT, capacity is below maxTickets, the days are taken, or the event was changed concurrently.',
    ),
    422: problemResponse('Places does not know the place or refuses the booking.'),
    503: problemResponse('Places is unavailable.'),
  },
});

export const findEventsRoute = defineRoute({
  operationId: 'findEvents',
  method: 'get',
  path: '/events',
  summary: 'Search public PUBLISHED events',
  description:
    'Returns a page of PUBLISHED events, optionally filtered by category, city, and start date range. No dependency on any external service.',
  tags: ['Events'],
  auth: 'public',
  request: {
    query: z.object({
      category: z
        .enum([
          'MUSIC',
          'THEATER',
          'SPORTS',
          'CONFERENCE',
          'OTHER',
        ] as const satisfies readonly EventCategoryValue[])
        .optional(),
      city: z.string().trim().min(1).optional(),
      from: z.iso
        .datetime({ offset: true })
        .transform((s) => new Date(s))
        .optional(),
      to: z.iso
        .datetime({ offset: true })
        .transform((s) => new Date(s))
        .optional(),
      page: queryInteger.pipe(z.number().min(1)).default(1),
      limit: queryInteger.pipe(z.number().min(1).max(100)).default(20),
    }),
  },
  responses: {
    200: jsonResponse(eventPageSchema, 'A page of published events.'),
    400: problemResponse('Invalid query parameters.'),
  },
});

export const eventsRouteDefinitions = [findEventsRoute, requestPlacesRoute, bookPlaceRoute];

export interface EventsUseCases {
  findEvents: FindEvents;
  requestPlaces: RequestPlaces;
  bookPlace: BookPlace;
}

/** Binds the event routes to their use cases (called by the composition root). */
export function eventsRoutes(useCases: EventsUseCases): BoundRoute[] {
  return [
    bind(findEventsRoute, async ({ query }, res) => {
      res.json(
        await useCases.findEvents.execute(
          {
            ...(query.category !== undefined ? { category: query.category } : {}),
            ...(query.city !== undefined ? { city: query.city } : {}),
            ...(query.from !== undefined ? { from: query.from } : {}),
            ...(query.to !== undefined ? { to: query.to } : {}),
          },
          { page: query.page, limit: query.limit },
        ),
      );
    }),
    bind(requestPlacesRoute, async ({ params, query }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.requestPlaces.execute(params.eventId, userId!, query.city));
    }),
    bind(bookPlaceRoute, async ({ params, body }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.bookPlace.execute(params.eventId, userId!, body.placeId));
    }),
  ];
}
