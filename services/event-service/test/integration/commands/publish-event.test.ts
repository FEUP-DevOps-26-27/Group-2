import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { PublishEvent } from '../../../src/application/commands/publish-event.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { CapacityExceededError } from '../../../src/domain/errors.js';
import { Venue } from '../../../src/domain/place.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { aDraft } from '../../support/events.js';
import { FakePlaces } from '../../support/fakes.js';

describeDb('publish-event command (Postgres + outbox)', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  const places = new FakePlaces();
  places.venues.set(
    'venue-1',
    Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 }),
  );
  const publishEvent = new PublishEvent(
    repository,
    new PrismaUnitOfWork(prisma),
    new IntegrationEventMapper(),
    places,
    () => new Date('2027-01-01T12:00:00Z'),
  );

  const bookedDraft = (maxTickets: number) =>
    aDraft({
      maxTickets,
      placeId: 'venue-1',
      reservationId: randomUUID(),
      placeName: 'Old name',
      city: 'Old city',
    });

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('publishes and stores EventPublished in the same transaction', async () => {
    const draft = bookedDraft(100);
    await repository.add(draft);

    await publishEvent.execute(draft.eventId, draft.promoterId);

    const saved = await repository.findById(draft.eventId);
    expect(saved?.status).toBe('PUBLISHED');
    expect(saved?.booking).toMatchObject({ placeName: 'Coliseu', city: 'Porto' });
    expect(saved?.version).toBe(1);
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.type).toBe('EventPublished');
    expect(outbox[0]?.payload).toMatchObject({
      type: 'EventPublished',
      payload: {
        eventId: draft.eventId,
        placeId: 'venue-1',
        reservationId: draft.reservationId,
        maxTickets: 100,
      },
    });
  });

  it('a failed precondition changes nothing and writes no outbox row', async () => {
    const draft = bookedDraft(1000);
    await repository.add(draft);

    await expect(publishEvent.execute(draft.eventId, draft.promoterId)).rejects.toThrow(
      CapacityExceededError,
    );
    expect((await repository.findById(draft.eventId))?.status).toBe('DRAFT');
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
