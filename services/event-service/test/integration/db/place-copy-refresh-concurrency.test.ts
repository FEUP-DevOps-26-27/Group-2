import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { PrismaUnitOfWork } from '../../../src/adapters/db/prisma-unit-of-work.js';
import { PlaceCopyRefresh } from '../../../src/application/place-copy-refresh.js';
import type { PlacesClient } from '../../../src/application/ports.js';
import { Event } from '../../../src/domain/event.js';
import { Venue } from '../../../src/domain/place.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { anEvent } from '../../support/events.js';

describeDb('PlaceCopyRefresh against the database', () => {
  const prisma = testPrisma();
  const repo = new PrismaEventRepository(prisma);

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  const places = (venue: Venue): PlacesClient =>
    ({ getVenue: () => Promise.resolve(venue) }) as unknown as PlacesClient;
  const refreshWith = (venue: Venue) =>
    new PlaceCopyRefresh(
      places(venue),
      new PrismaUnitOfWork(prisma),
      { recordFallback: () => undefined },
      { warn: () => undefined, error: () => undefined },
    );

  it('saves a changed copy', async () => {
    const event = anEvent();
    await repo.add(event);
    const loaded = (await repo.findById(event.eventId))!;

    const result = await refreshWith(
      Venue.of({ placeId: 'venue-1', name: 'Coliseu Novo', city: 'Matosinhos', capacity: 500 }),
    ).refresh(loaded);

    expect(result.booking?.placeName).toBe('Coliseu Novo');
    const stored = (await repo.findById(event.eventId))!;
    expect(stored.booking?.placeName).toBe('Coliseu Novo');
    expect(stored.version).toBe(1);
  });

  it('another writer changed the event after the load: returns the loaded event and keeps the stored row', async () => {
    const event = anEvent();
    await repo.add(event);
    const loaded = (await repo.findById(event.eventId))!;

    // A concurrent Rebooking: new place and reservation, version bumped.
    const other = Event.fromSnapshot({
      ...loaded.toSnapshot(),
      placeId: 'venue-2',
      reservationId: 'reservation-2',
      placeName: 'Altice Arena',
      city: 'Lisboa',
    });
    await repo.update(other);

    const result = await refreshWith(
      Venue.of({ placeId: 'venue-1', name: 'Coliseu Novo', city: 'Matosinhos', capacity: 500 }),
    ).refresh(loaded);

    expect(result).toBe(loaded);
    expect(result.booking?.placeName).toBe('Coliseu');
    const stored = (await repo.findById(event.eventId))!;
    expect(stored.booking?.placeId).toBe('venue-2');
    expect(stored.booking?.placeName).toBe('Altice Arena');
    expect(stored.version).toBe(1);
  });
});
