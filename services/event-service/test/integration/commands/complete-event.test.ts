import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { CompleteEndedEvents } from '../../../src/application/commands/complete-ended-events.js';
import { CompleteEvent } from '../../../src/application/commands/complete-event.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import type { ApplicationLogger } from '../../../src/application/ports.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { aDraft, anEvent } from '../../support/events.js';

const NOW = new Date('2027-01-11T00:00:00Z');
const ended = {
  startDateTime: new Date('2027-01-10T20:00:00Z'),
  endDateTime: new Date('2027-01-10T23:00:00Z'),
};
const future = {
  startDateTime: new Date('2027-02-10T20:00:00Z'),
  endDateTime: new Date('2027-02-10T23:00:00Z'),
};

describeDb('complete-event commands', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  const completeEvent = new CompleteEvent(
    new PrismaUnitOfWork(prisma),
    new IntegrationEventMapper(),
  );

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('completes a PUBLISHED event that has ended and writes EventCompleted', async () => {
    const event = anEvent(ended);
    await repository.add(event);

    expect(await completeEvent.execute(event.eventId, NOW)).toBe('completed');

    expect((await repository.findById(event.eventId))?.status).toBe('COMPLETED');
    const rows = await prisma.outboxMessage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe('EventCompleted');
  });

  it('skips an event that has not ended', async () => {
    const event = anEvent(future);
    await repository.add(event);

    expect(await completeEvent.execute(event.eventId, NOW)).toBe('skipped');

    expect((await repository.findById(event.eventId))?.status).toBe('PUBLISHED');
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it('skips a missing event', async () => {
    expect(await completeEvent.execute('3f2b8c1e-0000-4000-8000-000000000000', NOW)).toBe(
      'skipped',
    );
  });

  it('CompleteEndedEvents completes only the due events and counts them', async () => {
    await repository.add(anEvent(ended));
    await repository.add(anEvent(ended));
    await repository.add(anEvent(future));
    await repository.add(aDraft(ended));
    const logger: ApplicationLogger = { warn: vi.fn(), error: vi.fn() };

    const result = await new CompleteEndedEvents(repository, completeEvent, logger).run(NOW);

    expect(result).toEqual({ completed: 2, failed: 0 });
    expect(await prisma.outboxMessage.count()).toBe(2);
  });

  it('CompleteEndedEvents keeps going when one event fails', async () => {
    await repository.add(anEvent(ended));
    await repository.add(anEvent(ended));
    let calls = 0;
    const flaky = {
      execute: (eventId: string, now: Date) => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('db down'));
        return completeEvent.execute(eventId, now);
      },
    } as CompleteEvent;
    const logger: ApplicationLogger = { warn: vi.fn(), error: vi.fn() };

    const result = await new CompleteEndedEvents(repository, flaky, logger).run(NOW);

    expect(result).toEqual({ completed: 1, failed: 1 });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
