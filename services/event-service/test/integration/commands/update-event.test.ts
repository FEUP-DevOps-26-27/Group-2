import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { BookingFlow } from '../../../src/application/booking-flow.js';
import { UpdateEvent } from '../../../src/application/commands/update-event.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import { TicketsAlreadySoldError } from '../../../src/domain/errors.js';
import { Venue } from '../../../src/domain/place.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { aDraft, anEvent } from '../../support/events.js';
import { FakePlaces, FakeTickets, SilentLogger } from '../../support/fakes.js';

describeDb('update-event command (Postgres + outbox)', () => {
  const prisma = testPrisma();
  const repository = new PrismaEventRepository(prisma);
  let places: FakePlaces;
  let tickets: FakeTickets;
  let updateEvent: UpdateEvent;

  const details = {
    title: 'Concert',
    description: 'A concert',
    category: 'MUSIC',
    maxTickets: 100,
  };

  beforeEach(async () => {
    await truncateAll(prisma);
    places = new FakePlaces();
    places.venues.set(
      'venue-1',
      Venue.of({ placeId: 'venue-1', name: 'Coliseu', city: 'Porto', capacity: 500 }),
    );
    places.venues.set(
      'venue-2',
      Venue.of({ placeId: 'venue-2', name: 'Altice', city: 'Lisboa', capacity: 1000 }),
    );
    tickets = new FakeTickets();
    updateEvent = new UpdateEvent(
      repository,
      new PrismaUnitOfWork(prisma),
      new IntegrationEventMapper(),
      places,
      tickets,
      new BookingFlow(places, new SilentLogger()),
    );
  });
  afterAll(() => prisma.$disconnect());

  it('DRAFT: saves the new details, writes no outbox row', async () => {
    const draft = aDraft();
    await repository.add(draft);

    await updateEvent.execute(draft.eventId, draft.promoterId, { ...details, title: 'New' });

    const saved = await repository.findById(draft.eventId);
    expect(saved?.details.title).toBe('New');
    expect(saved?.version).toBe(1);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it('PUBLISHED, new maxTickets: saves it and EventUpdated in the same transaction', async () => {
    const event = anEvent();
    await repository.add(event);

    await updateEvent.execute(event.eventId, event.promoterId, { ...details, maxTickets: 300 });

    expect((await repository.findById(event.eventId))?.details.ticketLimit.value).toBe(300);
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox.map((m) => m.type)).toEqual(['EventUpdated']);
    expect(outbox[0]?.payload).toMatchObject({
      type: 'EventUpdated',
      payload: { eventId: event.eventId, title: 'Concert', maxTickets: 300 },
    });
  });

  it('PUBLISHED, new place: saves the new booking and EventPlaceChanged', async () => {
    const event = anEvent();
    await repository.add(event);
    places.nextBookingId = 'booking-rebooked';

    await updateEvent.execute(event.eventId, event.promoterId, { ...details, placeId: 'venue-2' });

    const saved = await repository.findById(event.eventId);
    expect(saved?.booking).toMatchObject({
      placeId: 'venue-2',
      reservationId: 'booking-rebooked',
      placeName: 'Altice',
      city: 'Lisboa',
    });
    const outbox = await prisma.outboxMessage.findMany();
    expect(outbox.map((m) => m.type)).toEqual(['EventPlaceChanged']);
  });

  it('a failed check changes nothing and writes no outbox row', async () => {
    const event = anEvent();
    await repository.add(event);
    tickets.taken.set(event.eventId, 60);

    await expect(
      updateEvent.execute(event.eventId, event.promoterId, { ...details, maxTickets: 50 }),
    ).rejects.toBeInstanceOf(TicketsAlreadySoldError);

    const saved = await repository.findById(event.eventId);
    expect(saved?.details.ticketLimit.value).toBe(100);
    expect(saved?.version).toBe(0);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
