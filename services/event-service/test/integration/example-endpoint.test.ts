// Worked example for endpoint authors (see README "How to add an endpoint"). The routes below
// exist only in this test, so no real issue is taken; real commands/queries live in
// src/application and real routers in src/adapters/http.
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { PrismaEventRepository } from '../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../src/adapters/db/prisma-unit-of-work.js';
import { createApp } from '../../src/adapters/http/app.js';
import { identity } from '../../src/adapters/http/auth.js';
import { bind, defineRoute, jsonResponse, problemResponse } from '../../src/adapters/http/route.js';
import { IntegrationEventMapper } from '../../src/application/integration-events.js';
import type { EventRepository, UnitOfWork } from '../../src/application/ports.js';
import { EventNotFoundError } from '../../src/domain/errors.js';
import { CancellationReason } from '../../src/domain/event-lifecycle.js';
import { asUser, testVerifier } from '../support/auth.js';
import { describeDb, testPrisma, truncateAll } from '../support/db.js';
import { aDraft, anEvent } from '../support/events.js';

// --- application/queries/<op>.ts: a query reads through a port ---------------------------
class ExampleGetEvent {
  constructor(private readonly events: EventRepository) {}

  async execute(eventId: string, userId: string | undefined) {
    const event = await this.events.findById(eventId);
    if (!event || !event.isVisibleTo(userId)) throw new EventNotFoundError(eventId);
    return event.toSnapshot();
  }
}

// --- application/commands/<op>.ts: load, check, one aggregate method, save + outbox in one tx --
class ExampleCancelEvent {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly mapper: IntegrationEventMapper,
  ) {}

  execute(eventId: string, userId: string, reason: string): Promise<void> {
    return this.uow.run(async (tx) => {
      const event = await tx.events.findById(eventId);
      if (!event) throw new EventNotFoundError(eventId);
      event.assertOwnedBy(userId);
      event.cancel(CancellationReason.of(reason));
      await tx.events.update(event);
      await tx.outbox.add(this.mapper.toOutboxMessages(event.pullDomainEvents()));
    });
  }
}

// --- adapters/http/routes/<feature>.routes.ts: the documented contract (schemas, auth, responses) --
const eventIdParams = z.object({ eventId: z.string().min(1) });
const cancelBody = z.object({ reason: z.string().min(1) });
// The response is the contract, not the domain snapshot: map to it explicitly. A schema reused by
// several routes gets `.meta({ id })` and becomes one `components.schemas` entry.
const exampleEventSchema = z
  .object({ eventId: z.string(), title: z.string(), status: z.string() })
  .meta({ id: 'ExampleEvent' });

const getEventRoute = defineRoute({
  operationId: 'exampleGetEvent',
  method: 'get',
  path: '/example/events/:eventId',
  summary: 'Get an event',
  tags: ['Example'],
  auth: 'public',
  request: { params: eventIdParams },
  responses: {
    200: jsonResponse(exampleEventSchema, 'The event.'),
    404: problemResponse('The event does not exist or is not visible to the caller.'),
  },
});

const cancelEventRoute = defineRoute({
  operationId: 'exampleCancelEvent',
  method: 'post',
  path: '/example/events/:eventId/cancel',
  summary: 'Cancel an event',
  tags: ['Example'],
  auth: 'user',
  request: { params: eventIdParams, body: cancelBody },
  responses: {
    204: { description: 'The event is cancelled.' },
    403: problemResponse('The caller does not own the event.'),
    404: problemResponse('The event does not exist.'),
  },
});

const exampleDefinitions = [getEventRoute, cancelEventRoute];

// --- main/api.ts: bind each definition to a handler (caller rule and validation come from it) ----
// `params`/`body` are typed from the schemas, and `res.json` accepts only a declared JSON response.
function exampleRoutes(getEvent: ExampleGetEvent, cancelEvent: ExampleCancelEvent) {
  return [
    bind(getEventRoute, async ({ params }, res) => {
      const event = await getEvent.execute(params.eventId, identity(res).userId);
      res.json({ eventId: event.eventId, title: event.title, status: event.status });
    }),
    bind(cancelEventRoute, async ({ params, body }, res) => {
      await cancelEvent.execute(params.eventId, identity(res).userId!, body.reason);
      res.status(204).end();
    }),
  ];
}

describeDb('example endpoint (pattern to copy)', () => {
  const prisma = testPrisma();
  const repo = new PrismaEventRepository(prisma);
  // --- main/api.ts: the composition root wires adapters into use cases into routes ----------
  const app = createApp({
    logger: pino({ level: 'silent' }),
    routes: exampleRoutes(
      new ExampleGetEvent(repo),
      new ExampleCancelEvent(new PrismaUnitOfWork(prisma), new IntegrationEventMapper()),
    ),
    documentedRoutes: exampleDefinitions,
    verifier: testVerifier,
  });

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('query: a published event is public', async () => {
    const event = anEvent();
    await repo.add(event);
    const res = await request(app).get(`/example/events/${event.eventId}`);
    expect(res.status).toBe(200);
    expect(res.body.eventId).toBe(event.eventId);
  });

  it('query: a draft is visible only to its owner (404 for anyone else)', async () => {
    const draft = aDraft({ promoterId: 'owner' });
    await repo.add(draft);
    expect((await request(app).get(`/example/events/${draft.eventId}`)).status).toBe(404);
    const own = await request(app)
      .get(`/example/events/${draft.eventId}`)
      .set(await asUser('owner'));
    expect(own.status).toBe(200);
  });

  it('command: cancels and writes EventCancelled to the outbox in the same transaction', async () => {
    const event = anEvent({ promoterId: 'owner' });
    await repo.add(event);
    const res = await request(app)
      .post(`/example/events/${event.eventId}/cancel`)
      .set(await asUser('owner'))
      .send({ reason: 'Artist ill' });
    expect(res.status).toBe(204);
    expect((await repo.findById(event.eventId))?.status).toBe('CANCELLED');
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox.map((m) => m.type)).toEqual(['EventCancelled']);
  });

  it('command: 401 without a user, 403 problem for a non-owner, 400 for a bad body', async () => {
    const event = anEvent({ promoterId: 'owner' });
    await repo.add(event);
    const url = `/example/events/${event.eventId}/cancel`;
    expect((await request(app).post(url).send({ reason: 'x' })).status).toBe(401);
    const other = await request(app)
      .post(url)
      .set(await asUser('someone'))
      .send({ reason: 'x' });
    expect(other.status).toBe(403);
    expect(other.body.type).toBe('urn:group2:problem:not-event-owner');
    expect(
      (
        await request(app)
          .post(url)
          .set(await asUser('owner'))
          .send({})
      ).status,
    ).toBe(400);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
