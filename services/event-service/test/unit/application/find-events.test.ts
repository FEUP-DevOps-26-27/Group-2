import { describe, expect, it } from 'vitest';
import { FindEvents } from '../../../src/application/queries/find-events.js';
import { aDraft, anEvent } from '../../support/events.js';
import { InMemoryEvents } from '../../support/fakes.js';

describe('FindEvents', () => {
  const portoMusic = anEvent({
    category: 'MUSIC',
    city: 'Porto',
    startDateTime: new Date('2027-02-01T20:00:00Z'),
    endDateTime: new Date('2027-02-01T23:00:00Z'),
  });
  const lisbonSports = anEvent({
    category: 'SPORTS',
    city: 'Lisbon',
    startDateTime: new Date('2027-03-01T20:00:00Z'),
    endDateTime: new Date('2027-03-01T23:00:00Z'),
  });
  const draft = aDraft();
  const query = new FindEvents(new InMemoryEvents(portoMusic, lisbonSports, draft));

  it('returns only PUBLISHED events', async () => {
    const res = await query.execute({}, { page: 1, limit: 20 });
    expect(res.total).toBe(2);
    expect(res.items.map((e) => e.eventId)).toEqual([portoMusic.eventId, lisbonSports.eventId]);
  });

  it('filters by category, city, and date range', async () => {
    expect(
      (await query.execute({ category: 'SPORTS' }, { page: 1, limit: 20 })).items,
    ).toHaveLength(1);
    expect((await query.execute({ city: 'porto' }, { page: 1, limit: 20 })).items).toHaveLength(1);
    const ranged = await query.execute(
      { from: new Date('2027-02-15T00:00:00Z'), to: new Date('2027-03-15T00:00:00Z') },
      { page: 1, limit: 20 },
    );
    expect(ranged.items.map((e) => e.eventId)).toEqual([lisbonSports.eventId]);
  });
});
