import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { PostponeEvent } from '../../../src/application/commands/postpone-event.js';
import { PlacesRefusedError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { anEvent } from '../../support/events.js';
import { FakePlaces, SilentLogger } from '../../support/fakes.js';

describeDb('postpone-event command (Postgres + outbox)', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  let places: FakePlaces;
  let postponeEvent: PostponeEvent;

  beforeEach(async () => {
    await truncateAll(prisma);
    places = new FakePlaces();
    postponeEvent = new PostponeEvent(
      repository,
      new PrismaUnitOfWork(prisma),
      new IntegrationEventMapper(),
      new BookingFlow(places, new SilentLogger()),
      () => new Date('2027-01-01T12:00:00Z'),
    );
  });
  afterAll(() => prisma.$disconnect());

  it('time-only change: saves the new dates and EventPostponed in the same transaction', async () => {
    const event = anEvent();
    await repository.add(event);

    await postponeEvent.execute(
      event.eventId,
      event.promoterId,
      new Date('2027-01-10T21:00:00Z'),
      new Date('2027-01-10T23:30:00Z'),
    );

    const saved = await repository.findById(event.eventId);
    expect(saved?.status).toBe('PUBLISHED');
    expect(saved?.schedule.startDateTime).toEqual(new Date('2027-01-10T21:00:00Z'));
    expect(saved?.reservationId).toBe(event.reservationId);
    expect(saved?.version).toBe(1);
    expect(places.bookCalls).toEqual([]);
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.type).toBe('EventPostponed');
    expect(outbox[0]?.payload).toMatchObject({
      type: 'EventPostponed',
      payload: {
        eventId: event.eventId,
        reservationId: event.reservationId,
        newStartDateTime: '2027-01-10T21:00:00.000Z',
        newEndDateTime: '2027-01-10T23:30:00.000Z',
      },
    });
  });

  it('day change: saves the new booking id from the Rebooking', async () => {
    const event = anEvent();
    await repository.add(event);
    places.nextBookingId = 'booking-rebooked';

    await postponeEvent.execute(
      event.eventId,
      event.promoterId,
      new Date('2027-02-14T20:00:00Z'),
      new Date('2027-02-14T23:00:00Z'),
    );

    const saved = await repository.findById(event.eventId);
    expect(saved?.reservationId).toBe('booking-rebooked');
    expect(places.bookCalls[0]?.replacesBookingId).toBe(event.reservationId);
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox.map((m) => m.type)).toEqual(['EventPostponed']);
    expect(outbox[0]?.payload).toMatchObject({ payload: { reservationId: 'booking-rebooked' } });
  });

  it('Places refusing the Rebooking changes nothing and writes no outbox row', async () => {
    const event = anEvent();
    await repository.add(event);
    places.bookFailure = new PlacesRefusedError('conflict', 'days-taken', 'taken');

    await expect(
      postponeEvent.execute(
        event.eventId,
        event.promoterId,
        new Date('2027-02-14T20:00:00Z'),
        new Date('2027-02-14T23:00:00Z'),
      ),
    ).rejects.toBeInstanceOf(PlacesRefusedError);

    const saved = await repository.findById(event.eventId);
    expect(saved?.schedule.startDateTime).toEqual(new Date('2027-01-10T20:00:00Z'));
    expect(saved?.version).toBe(0);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
