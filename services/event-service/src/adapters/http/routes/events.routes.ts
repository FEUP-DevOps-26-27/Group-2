import { z } from 'zod';
import type { BookPlace } from '../../../application/commands/book-place.js';
import type { GetEventRating } from '../../../application/queries/get-event-rating.js';
import type { RequestPlaces } from '../../../application/queries/request-places.js';
import { identity } from '../auth.js';
import { bind, defineRoute, jsonResponse, problemResponse, type BoundRoute } from '../route.js';
import { queryBoolean } from '../validate.js';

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

const reviewSummarySchema = z.object({
  reviewId: z.string(),
  rating: z.number(),
  comment: z.string().nullable(),
  createdAt: z.string(),
});

const eventRatingSchema = z.union([
  z.object({
    averageRating: z.number().nullable(),
    reviewCount: z.int().nonnegative(),
    reviews: z.array(reviewSummarySchema).optional(),
  }),
  z.object({}),
]);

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

export const getEventRatingRoute = defineRoute({
  operationId: 'getEventRating',
  method: 'get',
  path: '/events/:eventId/rating',
  summary: 'Rating and optional reviews of a COMPLETED event',
  description:
    'Reads the event rating (and reviews when includeReviews=true) from Reviews (Group 1). Returns {} without calling Reviews when the event is not COMPLETED.',
  tags: ['Events'],
  auth: 'user',
  callsOtherServices: true,
  request: {
    params: eventParams,
    query: z.object({ includeReviews: queryBoolean.default(false) }),
  },
  responses: {
    200: jsonResponse(
      eventRatingSchema,
      'The rating summary (and optional reviews), or {} when the event is not COMPLETED.',
    ),
    400: problemResponse('Invalid event id or query.'),
    401: problemResponse('Missing or invalid bearer token.'),
    404: problemResponse('The event does not exist or is not visible to the caller.'),
    503: problemResponse('Reviews is unavailable.'),
  },
});

export const eventsRouteDefinitions = [requestPlacesRoute, bookPlaceRoute, getEventRatingRoute];

export interface EventsUseCases {
  requestPlaces: RequestPlaces;
  bookPlace: BookPlace;
  getEventRating: GetEventRating;
}

/** Binds the event routes to their use cases (called by the composition root). */
export function eventsRoutes(useCases: EventsUseCases): BoundRoute[] {
  return [
    bind(requestPlacesRoute, async ({ params, query }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.requestPlaces.execute(params.eventId, userId!, query.city));
    }),
    bind(bookPlaceRoute, async ({ params, body }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.bookPlace.execute(params.eventId, userId!, body.placeId));
    }),
    bind(getEventRatingRoute, async ({ params, query }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.getEventRating.execute(params.eventId, userId, query.includeReviews));
    }),
  ];
}
