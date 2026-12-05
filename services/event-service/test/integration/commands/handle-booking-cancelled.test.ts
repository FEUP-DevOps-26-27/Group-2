import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { HandleBookingCancelled } from '../../../src/application/commands/handle-booking-cancelled.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { anEvent } from '../../support/events.js';
import { Event } from '../../../src/domain/event.js';
import { eventSnapshot } from '../../support/events.js';

describeDb('handle-booking-cancelled command', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  const handler = new HandleBookingCancelled(
    new PrismaUnitOfWork(prisma),
    new IntegrationEventMapper(),
  );
  const input = (bookingId: string, cancelledBy = 'places') => ({
    messageId: randomUUID(),
    bookingId,
    cancelledBy,
  });

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('PUBLISHED event is cancelled with VENUE_CANCELLED', async () => {
    const event = anEvent();
    await repository.add(event);

    expect(await handler.execute(input(event.reservationId!))).toBe('cancelled');

    expect((await repository.findById(event.eventId))?.status).toBe('CANCELLED');
    const rows = await prisma.outboxMessage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe('EventCancelled');
    expect((rows[0]?.payload as { payload: { reason: string } }).payload.reason).toBe(
      'VENUE_CANCELLED',
    );
  });

  it('DRAFT event loses its place', async () => {
    const event = Event.fromSnapshot(eventSnapshot({ status: 'DRAFT' }));
    await repository.add(event);

    expect(await handler.execute(input(event.reservationId!))).toBe('place-released');

    const reloaded = await repository.findById(event.eventId);
    expect(reloaded?.booking).toBeNull();
    expect(reloaded?.status).toBe('DRAFT');
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it('cancelledBy events is ignored', async () => {
    const event = anEvent();
    await repository.add(event);

    expect(await handler.execute(input(event.reservationId!, 'events'))).toBe('ignored');

    expect((await repository.findById(event.eventId))?.status).toBe('PUBLISHED');
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it('unknown booking id', async () => {
    expect(await handler.execute(input(randomUUID()))).toBe('unknown-booking');
  });

  it('duplicate message acts once', async () => {
    const event = anEvent();
    await repository.add(event);
    const message = input(event.reservationId!);

    expect(await handler.execute(message)).toBe('cancelled');
    expect(await handler.execute(message)).toBe('duplicate');

    expect(await prisma.outboxMessage.count({ where: { type: 'EventCancelled' } })).toBe(1);
  });
});
