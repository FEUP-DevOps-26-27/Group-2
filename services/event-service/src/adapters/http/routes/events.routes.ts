import { z } from 'zod';
import type { BookPlace } from '../../../application/commands/book-place.js';
import type { CreateEvent } from '../../../application/commands/create-event.js';
import type { CancelEvent } from '../../../application/commands/cancel-event.js';
import type { DeleteEvent } from '../../../application/commands/delete-event.js';
import type { PublishEvent } from '../../../application/commands/publish-event.js';
import type { PostponeEvent } from '../../../application/commands/postpone-event.js';
import type { UpdateEvent } from '../../../application/commands/update-event.js';
import type { FindEvents } from '../../../application/queries/find-events.js';
import type { GetEventDetails } from '../../../application/queries/get-event-details.js';
import type { GetEventRating } from '../../../application/queries/get-event-rating.js';
import type { GetReviewEligibility } from '../../../application/queries/get-review-eligibility.js';
import type { ListMyEvents } from '../../../application/queries/list-my-events.js';
import type { RequestPlaces } from '../../../application/queries/request-places.js';
import type { EventCategoryValue } from '../../../domain/event-details.js';
import { CancellationReason, EVENT_STATUSES } from '../../../domain/event-lifecycle.js';
import { identity } from '../auth.js';
import { bind, defineRoute, jsonResponse, problemResponse, type BoundRoute } from '../route.js';
import { queryBoolean, queryInteger } from '../validate.js';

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

const createEventBody = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000),
  category: z.enum(['MUSIC', 'THEATER', 'SPORTS', 'CONFERENCE', 'OTHER']),
  maxTickets: z.int().positive(),
  startDateTime: z.iso.datetime({ offset: true }).describe('Must be in the future.'),
  endDateTime: z.iso.datetime({ offset: true }).describe('Must be after startDateTime.'),
  minAge: z.int().nonnegative().optional(),
});

export const createEventRoute = defineRoute({
  operationId: 'createEvent',
  method: 'post',
  path: '/events',
  summary: 'Create a DRAFT event',
  description:
    'Creates an event in the DRAFT state, owned by the caller and without a place. The Promoter service confirms synchronously that the caller is a promoter.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: { body: createEventBody },
  responses: {
    201: jsonResponse(z.object({ eventId: z.uuid() }), 'The event was created as a DRAFT.'),
    400: problemResponse(
      'Invalid body: unknown category, maxTickets <= 0, minAge < 0, startDateTime not before endDateTime or not in the future.',
    ),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the Promoter service does not know the caller.',
    ),
    503: problemResponse('The Promoter service is unavailable.'),
  },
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

const eventCategorySchema = z.enum([
  'MUSIC',
  'THEATER',
  'SPORTS',
  'CONFERENCE',
  'OTHER',
] as const satisfies readonly EventCategoryValue[]);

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
      category: eventCategorySchema.optional(),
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

export const cancelEventRoute = defineRoute({
  operationId: 'cancelEvent',
  method: 'post',
  path: '/events/:eventId/cancel',
  summary: 'Cancel a PUBLISHED event',
  description:
    'Transitions a PUBLISHED event to CANCELLED and writes EventCancelled to the outbox. Owner only, PUBLISHED only.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  request: {
    params: eventParams,
    body: z.object({
      reason: z.string().trim().min(1).max(CancellationReason.MAX_LENGTH),
    }),
  },
  responses: {
    204: { description: 'The event is cancelled.' },
    400: problemResponse('Invalid event id or cancellation reason.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse('The event is not PUBLISHED, or was changed concurrently.'),
  },
});

export const deleteEventRoute = defineRoute({
  operationId: 'deleteEvent',
  method: 'delete',
  path: '/events/:eventId',
  summary: 'Delete a DRAFT event',
  description:
    'Cancels the booking with Places (Group 5) if the event has one, then removes the event. Owner only, DRAFT only. If Places is unavailable the event is kept (503).',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: { params: eventParams },
  responses: {
    204: { description: 'The event is deleted.' },
    400: problemResponse('Invalid event id.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse('The event is not a DRAFT, or was changed concurrently.'),
    503: problemResponse('Places is unavailable; the event was not deleted.'),
  },
});

export const publishEventRoute = defineRoute({
  operationId: 'publishEvent',
  method: 'post',
  path: '/events/:eventId/publish',
  summary: 'Publish a DRAFT event',
  description:
    'Transitions a DRAFT with a booked place and a start in the future to PUBLISHED. Reads the venue from Places (Group 5) to check that its capacity holds maxTickets and to refresh the place name and city, then writes EventPublished to the outbox in the same transaction. Owner only.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: { params: eventParams },
  responses: {
    204: { description: 'The event is published.' },
    400: problemResponse('Invalid event id.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse(
      'The event is not a DRAFT, has no booked place, has already started, the place holds fewer people than maxTickets, or the event was changed concurrently.',
    ),
    422: problemResponse('Places does not know the booked venue.'),
    503: problemResponse('Places is unavailable.'),
  },
});

export const postponeEventRoute = defineRoute({
  operationId: 'postponeEvent',
  method: 'post',
  path: '/events/:eventId/postpone',
  summary: 'Postpone a PUBLISHED event',
  description:
    'Gives a PUBLISHED event new dates; it stays PUBLISHED. If the booked days (Europe/Lisbon) change, the same venue is rebooked with Places (Group 5) for the new days and the event keeps the new booking; if only the time changes, Places is not called. EventPostponed is written to the outbox in the same transaction. Owner only.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: {
    params: eventParams,
    body: z.object({
      newStartDateTime: z.iso.datetime({ offset: true }).describe('Must be before newEndDateTime.'),
      newEndDateTime: z.iso.datetime({ offset: true }).describe('Must be in the future.'),
    }),
  },
  responses: {
    204: { description: 'The event has the new dates (and the new booking, after a Rebooking).' },
    400: problemResponse(
      'Invalid event id or body: newStartDateTime not before newEndDateTime, or newEndDateTime not in the future.',
    ),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse(
      'The event is not PUBLISHED, Places refuses the Rebooking (for example the days are taken), or the event was changed concurrently.',
    ),
    422: problemResponse('Places refuses the Rebooking as invalid.'),
    503: problemResponse('Places is unavailable.'),
  },
});

export const updateEventRoute = defineRoute({
  operationId: 'updateEvent',
  method: 'put',
  path: '/events/:eventId',
  summary: 'Update a DRAFT or PUBLISHED event',
  description:
    'Replaces title, description, category, maxTickets and minAge (left out = no minimum age). A placeId other than the current one books that venue with Places (Group 5) for the event days: a Booking if the event has none, a Rebooking if it has one. maxTickets must fit the capacity of the place and, while PUBLISHED, cover the tickets already taken (Tickets, Group 3). A PUBLISHED event writes EventPlaceChanged (new place) or EventUpdated (new title or maxTickets) to the outbox in the same transaction. Dates change only through postponeEvent. Owner only.',
  tags: ['Events'],
  auth: { roles: ['promoter'] },
  callsOtherServices: true,
  request: {
    params: eventParams,
    body: z.object({
      title: z.string().trim().min(1).max(200),
      description: z.string().max(5000),
      category: z.enum(['MUSIC', 'THEATER', 'SPORTS', 'CONFERENCE', 'OTHER']),
      maxTickets: z.int().positive(),
      minAge: z.int().nonnegative().nullable().optional(),
      placeId: z
        .uuid()
        .optional()
        .describe('The venue the event must have; the current one, or none, keeps the place.'),
    }),
  },
  responses: {
    204: { description: 'The event is updated.' },
    400: problemResponse('Invalid event id or body.'),
    401: problemResponse('Missing or invalid bearer token.'),
    403: problemResponse(
      'The token lacks the promoter role, or the caller does not own the event.',
    ),
    404: problemResponse('The event does not exist.'),
    409: problemResponse(
      'The event is not DRAFT or PUBLISHED, maxTickets exceeds the capacity of the place or is below the tickets already taken, Places refuses the booking (for example the days are taken), or the event was changed concurrently.',
    ),
    422: problemResponse('Places does not know the venue or refuses the booking as invalid.'),
    503: problemResponse('Places or Tickets is unavailable.'),
  },
});

export const getReviewEligibilityRoute = defineRoute({
  operationId: 'getReviewEligibility',
  method: 'get',
  path: '/events/review-eligibility',
  summary: 'May a user review a place as its promoter',
  description:
    'Eligible when the user (the promoterId) has at least one COMPLETED event at the venue (Places venue id, the event placeId). Computed from our own events; a user who is not a promoter or has no events gets false. Reviews (Group 1) only.',
  tags: ['Events'],
  auth: { services: ['reviews'] },
  request: {
    query: z.object({
      venueId: z.uuid().describe('Venue id from Places (Group 5).'),
      userId: z.string().trim().min(1).describe('User id from Users (Group 4).'),
    }),
  },
  responses: {
    200: jsonResponse(
      z.object({ eligible: z.boolean() }),
      'Whether the user may review the place as its promoter.',
    ),
    400: problemResponse('venueId or userId is missing or invalid.'),
    401: problemResponse('Missing X-Service-Name.'),
    403: problemResponse('The calling service is not Reviews.'),
  },
});

export const eventsRouteDefinitions = [
  getReviewEligibilityRoute,
  getEventDetailsRoute,
  listMyEventsRoute,
  findEventsRoute,
  getEventRatingRoute,
  createEventRoute,
  requestPlacesRoute,
  bookPlaceRoute,
  cancelEventRoute,
  deleteEventRoute,
  publishEventRoute,
  postponeEventRoute,
  updateEventRoute,
];

export interface EventsUseCases {
  getReviewEligibility: GetReviewEligibility;
  findEvents: FindEvents;
  getEventRating: GetEventRating;
  getEventDetails: GetEventDetails;
  listMyEvents: ListMyEvents;
  createEvent: CreateEvent;
  requestPlaces: RequestPlaces;
  bookPlace: BookPlace;
  cancelEvent: CancelEvent;
  deleteEvent: DeleteEvent;
  publishEvent: PublishEvent;
  postponeEvent: PostponeEvent;
  updateEvent: UpdateEvent;
}

/** Binds the event routes to their use cases (called by the composition root). */
export function eventsRoutes(useCases: EventsUseCases): BoundRoute[] {
  return [
    // Before any GET /events/:eventId, so `review-eligibility` is not read as an event id.
    bind(getReviewEligibilityRoute, async ({ query }, res) => {
      res.json(await useCases.getReviewEligibility.execute(query.venueId, query.userId));
    }),
    bind(createEventRoute, async ({ body }, res) => {
      const { userId } = identity(res);
      const created = await useCases.createEvent.execute(userId!, {
        ...body,
        startDateTime: new Date(body.startDateTime),
        endDateTime: new Date(body.endDateTime),
      });
      res.status(201).json(created);
    }),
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
    bind(getEventRatingRoute, async ({ params, query }, res) => {
      const { userId } = identity(res);
      res.json(await useCases.getEventRating.execute(params.eventId, userId, query.includeReviews));
    }),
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
    bind(cancelEventRoute, async ({ params, body }, res) => {
      const { userId } = identity(res);
      await useCases.cancelEvent.execute(params.eventId, userId!, body.reason);
      res.status(204).end();
    }),
    bind(deleteEventRoute, async ({ params }, res) => {
      const { userId } = identity(res);
      await useCases.deleteEvent.execute(params.eventId, userId!);
      res.status(204).end();
    }),
    bind(publishEventRoute, async ({ params }, res) => {
      const { userId } = identity(res);
      await useCases.publishEvent.execute(params.eventId, userId!);
      res.status(204).end();
    }),
    bind(postponeEventRoute, async ({ params, body }, res) => {
      const { userId } = identity(res);
      await useCases.postponeEvent.execute(
        params.eventId,
        userId!,
        new Date(body.newStartDateTime),
        new Date(body.newEndDateTime),
      );
      res.status(204).end();
    }),
    bind(updateEventRoute, async ({ params, body }, res) => {
      const { userId } = identity(res);
      await useCases.updateEvent.execute(params.eventId, userId!, body);
      res.status(204).end();
    }),
  ];
}
