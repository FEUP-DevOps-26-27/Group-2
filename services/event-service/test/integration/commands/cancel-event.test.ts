import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { CancelEvent } from '../../../src/application/commands/cancel-event.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { InvalidEventStateError } from '../../../src/domain/errors.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { aDraft, anEvent } from '../../support/events.js';

describeDb('cancel-event command (Postgres + outbox)', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  const cancelEvent = new CancelEvent(new PrismaUnitOfWork(prisma), new IntegrationEventMapper());

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('cancels a PUBLISHED event and stores EventCancelled in the same transaction', async () => {
    const event = anEvent();
    await repository.add(event);

    await cancelEvent.execute(event.eventId, event.promoterId, 'Venue closed');

    expect((await repository.findById(event.eventId))?.status).toBe('CANCELLED');
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.type).toBe('EventCancelled');
    expect(outbox[0]?.payload).toMatchObject({
      type: 'EventCancelled',
      payload: {
        eventId: event.eventId,
        reason: 'Venue closed',
        reservationId: event.reservationId,
      },
    });
  });

  it('rejects a non-PUBLISHED event without writing to the outbox', async () => {
    const draft = aDraft();
    await repository.add(draft);

    await expect(cancelEvent.execute(draft.eventId, draft.promoterId, 'Too early')).rejects.toThrow(
      InvalidEventStateError,
    );
    expect((await repository.findById(draft.eventId))?.status).toBe('DRAFT');
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
