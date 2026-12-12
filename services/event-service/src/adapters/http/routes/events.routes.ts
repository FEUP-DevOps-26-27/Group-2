import { z } from 'zod';
import type { BookPlace } from '../../../application/commands/book-place.js';
import type { GetEventDetails } from '../../../application/queries/get-event-details.js';
import type { ListMyEvents } from '../../../application/queries/list-my-events.js';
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

export const getEventDetailsRoute = defineRoute({
  operationId: 'getEventDetails',
  method: 'get',
  path: '/events/:eventId',
  summary: 'Get an event by id',
  description:
    'Returns event details. Public for PUBLISHED, COMPLETED and CANCELLED events; DRAFTs are visible only to their owner (404 otherwise). Owner reads refresh placeName and city from Places, falling back to the stored copy.',
  tags: ['Events'],
  auth: 'public',
  request: { params: eventParams },
  responses: {
    200: jsonResponse(eventSchema, 'The event.'),
    400: problemResponse('Invalid event id.'),
    404: problemResponse('The event does not exist or is not visible to the caller.'),
  },
});

export const listMyEventsRoute = defineRoute({
  operationId: 'listMyEvents',
  method: 'get',
  path: '/me/events',
  summary: 'List the authenticated promoter’s events',
  description:
    'Returns a page of the promoter’s own events, optionally filtered by status. Refreshes placeName and city from Places, falling back to the stored copy.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  request: {
    query: z.object({
      status: z.enum(EVENT_STATUSES).optional(),
      page: queryInteger.pipe(z.number().min(1)).default(1),
      limit: queryInteger.pipe(z.number().min(1).max(100)).default(20),
    }),
  },
  responses: {
    200: jsonResponse(eventPageSchema, 'A page of the promoter’s events.'),
    400: problemResponse('Invalid query parameters.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse('The token lacks the promoter role.'),
  },
});

export const eventsRouteDefinitions = [
  getEventDetailsRoute,
  listMyEventsRoute,
  requestPlacesRoute,
  bookPlaceRoute,
];

export interface EventsUseCases {
  getEventDetails: GetEventDetails;
  listMyEvents: ListMyEvents;
  requestPlaces: RequestPlaces;
  bookPlace: BookPlace;
}

/** Binds the event routes to their use cases (called by the composition root). */
export function eventsRoutes(useCases: EventsUseCases): BoundRoute[] {
  return [
    bind(getEventDetailsRoute, async ({ params }, res) => {
      res.json(await useCases.getEventDetails.execute(params.eventId, identity(res).userId));
    }),
    bind(listMyEventsRoute, async ({ query }, res) => {
      const { userId } = identity(res);
      res.json(
        await useCases.listMyEvents.execute(userId!, query.status, {
          page: query.page,
          limit: query.limit,
        }),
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
