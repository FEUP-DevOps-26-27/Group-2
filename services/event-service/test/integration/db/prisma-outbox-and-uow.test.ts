import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaOutbox } from '../../../src/adapters/db/prisma-outbox.js';
import { PrismaProcessedMessages } from '../../../src/adapters/db/prisma-processed-messages.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import type { OutboxMessage } from '../../../src/application/ports.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { anEvent } from '../../support/events.js';

const message = (type = 'EventPublished'): OutboxMessage => ({
  messageId: randomUUID(),
  type,
  routingKey: type,
  payload: { hello: 'world' },
  occurredAt: new Date('2026-12-05T10:00:00Z'),
});

describeDb('outbox, processed messages and unit of work', () => {
  const prisma = testPrisma();

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('outbox stores messages as unpublished', async () => {
    const [a, b] = [message(), message('EventCancelled')];
    await new PrismaOutbox(prisma).add([a, b]);
    const rows = await prisma.outboxMessage.findMany({ orderBy: { type: 'asc' } });
    expect(rows.map((r) => r.type)).toEqual(['EventCancelled', 'EventPublished']);
    expect(rows.every((r) => r.publishedAt === null && r.attempts === 0)).toBe(true);
    expect(rows.find((r) => r.id === a.messageId)?.payload).toEqual({ hello: 'world' });
  });

  it('markProcessed is true the first time and false for a duplicate', async () => {
    const processed = new PrismaProcessedMessages(prisma);
    expect(await processed.markProcessed('m1')).toBe(true);
    expect(await processed.markProcessed('m1')).toBe(false);
  });

  it('commits event and outbox together', async () => {
    const event = anEvent();
    const result = await new PrismaUnitOfWork(prisma).run(async (tx) => {
      await tx.events.add(event);
      await tx.outbox.add([message()]);
      return 'done';
    });
    expect(result).toBe('done');
    expect(await prisma.event.count()).toBe(1);
    expect(await prisma.outboxMessage.count()).toBe(1);
  });

  it('rolls back event and outbox together', async () => {
    const boom = new Error('boom');
    await expect(
      new PrismaUnitOfWork(prisma).run(async (tx) => {
        await tx.events.add(anEvent());
        await tx.outbox.add([message()]);
        await tx.processedMessages.markProcessed('m2');
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(await prisma.event.count()).toBe(0);
    expect(await prisma.outboxMessage.count()).toBe(0);
    expect(await prisma.processedMessage.count()).toBe(0);
  });
});
