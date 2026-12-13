import { beforeEach, describe, expect, it } from 'vitest';
import {
  CreateEvent,
  type CreateEventInput,
} from '../../../src/application/commands/create-event.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { InvalidEventDataError, NotAPromoterError } from '../../../src/domain/errors.js';
import { FakePromoters, InMemoryEvents } from '../../support/fakes.js';

const NOW = new Date('2027-01-01T12:00:00Z');

const input = (overrides: Partial<CreateEventInput> = {}): CreateEventInput => ({
  title: 'Concert',
  description: 'A concert',
  category: 'MUSIC',
  maxTickets: 100,
  startDateTime: new Date('2027-01-10T20:00:00Z'),
  endDateTime: new Date('2027-01-10T23:00:00Z'),
  ...overrides,
});

describe('CreateEvent', () => {
  let promoters: FakePromoters;
  let store: InMemoryEvents;
  let command: CreateEvent;

  beforeEach(() => {
    promoters = new FakePromoters('promoter-1');
    store = new InMemoryEvents();
    command = new CreateEvent(promoters, store.unitOfWork(), () => NOW);
  });

  it('saves a DRAFT without a place, owned by the caller, and returns its id', async () => {
    const { eventId } = await command.execute('promoter-1', input({ minAge: 18 }));

    const saved = store.get(eventId).toSnapshot();
    expect(saved).toMatchObject({
      eventId,
      promoterId: 'promoter-1',
      title: 'Concert',
      description: 'A concert',
      category: 'MUSIC',
      maxTickets: 100,
      minAge: 18,
      status: 'DRAFT',
      placeId: null,
      reservationId: null,
      startDateTime: new Date('2027-01-10T20:00:00Z'),
      endDateTime: new Date('2027-01-10T23:00:00Z'),
      version: 0,
    });
    expect(promoters.calls).toEqual(['promoter-1']);
  });

  it('minAge is optional', async () => {
    const { eventId } = await command.execute('promoter-1', input());
    expect(store.get(eventId).toSnapshot().minAge).toBeNull();
  });

  it('403 when the Promoter service does not know the caller', async () => {
    await expect(command.execute('someone', input())).rejects.toThrow(NotAPromoterError);
  });

  it('503 when the Promoter service is unavailable', async () => {
    promoters.failure = new DependencyUnavailableError('promoter-service');
    await expect(command.execute('promoter-1', input())).rejects.toThrow(
      DependencyUnavailableError,
    );
  });

  it.each([
    ['an unknown category', { category: 'CINEMA' }, 'invalid-category'],
    ['maxTickets = 0', { maxTickets: 0 }, 'invalid-max-tickets'],
    ['a negative minAge', { minAge: -1 }, 'invalid-min-age'],
    [
      'startDateTime == endDateTime',
      {
        startDateTime: new Date('2027-01-10T20:00:00Z'),
        endDateTime: new Date('2027-01-10T20:00:00Z'),
      },
      'invalid-dates',
    ],
    [
      'startDateTime after endDateTime',
      {
        startDateTime: new Date('2027-01-10T23:00:00Z'),
        endDateTime: new Date('2027-01-10T20:00:00Z'),
      },
      'invalid-dates',
    ],
    [
      'startDateTime in the past',
      {
        startDateTime: new Date('2026-12-31T20:00:00Z'),
        endDateTime: new Date('2027-01-10T23:00:00Z'),
      },
      'start-in-past',
    ],
    [
      'startDateTime equal to now',
      { startDateTime: NOW, endDateTime: new Date('2027-01-10T23:00:00Z') },
      'start-in-past',
    ],
  ] as const)(
    '400 for %s, without calling the Promoter service',
    async (_case, overrides, code) => {
      const err = await command
        .execute('promoter-1', input(overrides as Partial<CreateEventInput>))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InvalidEventDataError);
      expect((err as InvalidEventDataError).code).toBe(code);
      expect(promoters.calls).toEqual([]);
    },
  );
});
