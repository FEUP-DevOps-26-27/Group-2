import { afterAll, beforeEach, expect, it } from 'vitest';
import { PrismaEventRepository } from '../../../src/adapters/db/prisma-event-repository.js';
import { ConcurrencyConflictError } from '../../../src/application/errors.js';
import { EventDetails } from '../../../src/domain/event-details.js';
import { describeDb, testPrisma, truncateAll } from '../../support/db.js';
import { aDraft, anEvent } from '../../support/events.js';

describeDb('PrismaEventRepository', () => {
  const prisma = testPrisma();
  const repo = new PrismaEventRepository(prisma);

  beforeEach(() => truncateAll(prisma));
  afterAll(() => prisma.$disconnect());

  it('round-trips an event', async () => {
    const event = anEvent({ minAge: 18 });
    await repo.add(event);
    const loaded = await repo.findById(event.eventId);
    expect(loaded?.toSnapshot()).toEqual(event.toSnapshot());
  });

  it('round-trips a draft without a place', async () => {
    const draft = aDraft();
    await repo.add(draft);
    expect((await repo.findById(draft.eventId))?.toSnapshot()).toEqual(draft.toSnapshot());
  });

  it('returns null for an unknown id', async () => {
    expect(await repo.findById('nope')).toBeNull();
  });

  it('update saves the change and increments version', async () => {
    const event = anEvent();
    await repo.add(event);
    const loaded = (await repo.findById(event.eventId))!;
    loaded.refreshPlaceCopy({
      placeId: loaded.booking!.placeId,
      name: 'Coliseu Porto',
      city: 'Porto',
    });
    await repo.update(loaded);
    const reloaded = (await repo.findById(event.eventId))!;
    expect(reloaded.version).toBe(1);
    expect(reloaded.booking?.placeName).toBe('Coliseu Porto');
  });

  it('stale version: the second concurrent update is rejected', async () => {
    const event = anEvent();
    await repo.add(event);
    const first = (await repo.findById(event.eventId))!;
    const second = (await repo.findById(event.eventId))!;
    await repo.update(first);
    await expect(repo.update(second)).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });

  it('delete removes the event', async () => {
    const draft = aDraft();
    await repo.add(draft);
    await repo.delete((await repo.findById(draft.eventId))!);
    expect(await repo.findById(draft.eventId)).toBeNull();
  });

  it('delete with a stale version is rejected and keeps the event', async () => {
    const draft = aDraft();
    await repo.add(draft);
    const stale = (await repo.findById(draft.eventId))!;
    const fresh = (await repo.findById(draft.eventId))!;
    await repo.update(fresh);
    await expect(repo.delete(stale)).rejects.toBeInstanceOf(ConcurrencyConflictError);
    expect(await repo.findById(draft.eventId)).not.toBeNull();
  });

  it('search returns only PUBLISHED events, filtered and paginated', async () => {
    const jan = (d: number) => new Date(`2027-01-${String(d).padStart(2, '0')}T20:00:00Z`);
    const end = (d: number) => new Date(`2027-01-${String(d).padStart(2, '0')}T23:00:00Z`);
    for (const d of [10, 11, 12]) {
      await repo.add(anEvent({ startDateTime: jan(d), endDateTime: end(d) }));
    }
    await repo.add(anEvent({ city: 'Lisboa' }));
    await repo.add(anEvent({ category: 'SPORTS' }));
    await repo.add(aDraft());
    await repo.add(anEvent({ status: 'CANCELLED' }));

    const porto = await repo.search({ city: 'porto', category: 'MUSIC' }, { page: 2, limit: 2 });
    expect(porto.total).toBe(3);
    expect(porto.items).toHaveLength(1);
    expect(porto.items[0]?.schedule.startDateTime).toEqual(jan(12));

    const window = await repo.search({ from: jan(11), to: jan(11) }, { page: 1, limit: 10 });
    expect(window.items.map((e) => e.schedule.startDateTime)).toEqual([jan(11)]);

    const all = await repo.search({}, { page: 1, limit: 10 });
    expect(all.total).toBe(5);
    expect(all.items.every((e) => e.status === 'PUBLISHED')).toBe(true);
  });

  it('listByPromoter filters by promoter and optional status', async () => {
    await repo.add(anEvent({ promoterId: 'p1' }));
    await repo.add(aDraft({ promoterId: 'p1' }));
    await repo.add(anEvent({ promoterId: 'p2' }));
    const all = await repo.listByPromoter('p1', undefined, { page: 1, limit: 10 });
    expect(all.total).toBe(2);
    const drafts = await repo.listByPromoter('p1', 'DRAFT', { page: 1, limit: 10 });
    expect(drafts.items.map((e) => e.status)).toEqual(['DRAFT']);
  });

  it('findByReservationId finds the event holding that booking', async () => {
    const event = anEvent({ reservationId: 'booking-x' });
    await repo.add(event);
    expect((await repo.findByReservationId('booking-x'))?.eventId).toBe(event.eventId);
    expect(await repo.findByReservationId('other')).toBeNull();
  });

  it('findEndedPublished returns PUBLISHED events that have ended', async () => {
    const now = new Date('2027-01-11T00:00:00Z');
    const ended = anEvent();
    await repo.add(ended);
    await repo.add(
      anEvent({
        startDateTime: new Date('2027-02-01T20:00:00Z'),
        endDateTime: new Date('2027-02-01T23:00:00Z'),
      }),
    );
    await repo.add(anEvent({ status: 'CANCELLED' }));
    const found = await repo.findEndedPublished(now, 10);
    expect(found.map((e) => e.eventId)).toEqual([ended.eventId]);
  });

  it('hasCompletedEventAt is true only for a COMPLETED event at that place', async () => {
    await repo.add(anEvent({ promoterId: 'p1', placeId: 'v1', status: 'COMPLETED' }));
    await repo.add(anEvent({ promoterId: 'p1', placeId: 'v2' }));
    await repo.add(anEvent({ promoterId: 'p1', placeId: 'v2', status: 'CANCELLED' }));
    expect(await repo.hasCompletedEventAt('p1', 'v1')).toBe(true);
    expect(await repo.hasCompletedEventAt('p1', 'v2')).toBe(false);
    expect(await repo.hasCompletedEventAt('p2', 'v1')).toBe(false);
  });

  it('keeps details intact', async () => {
    const event = anEvent();
    await repo.add(event);
    const loaded = (await repo.findById(event.eventId))!;
    expect(loaded.details).toBeInstanceOf(EventDetails);
  });
});
