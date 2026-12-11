import { describe, expect, it } from 'vitest';
import { InvalidEventStateError } from '../../../src/domain/errors.js';
import {
  EVENT_STATUSES,
  EventLifecycle,
  type EventOperation,
  type EventStatus,
} from '../../../src/domain/event-lifecycle.js';

/** Expected table (spec §1.2, Figure 1). */
const allowed: Record<EventStatus, EventOperation[]> = {
  DRAFT: ['update', 'delete', 'requestPlaces', 'bookPlace', 'publish'],
  PUBLISHED: ['update', 'postpone', 'cancel', 'complete'],
  COMPLETED: [],
  CANCELLED: [],
};

const operations: EventOperation[] = [
  'update',
  'delete',
  'requestPlaces',
  'bookPlace',
  'publish',
  'postpone',
  'cancel',
  'complete',
];

describe('EventLifecycle', () => {
  for (const status of EVENT_STATUSES) {
    for (const operation of operations) {
      const ok = allowed[status].includes(operation);
      it(`${status} ${ok ? 'allows' : 'refuses'} ${operation}`, () => {
        expect(EventLifecycle.allows(operation, status)).toBe(ok);
        if (ok) expect(() => EventLifecycle.assertAllows(operation, status)).not.toThrow();
        else
          expect(() => EventLifecycle.assertAllows(operation, status)).toThrow(
            InvalidEventStateError,
          );
      });
    }
  }

  it('gives the next status: DRAFT → PUBLISHED → CANCELLED | COMPLETED', () => {
    expect(EventLifecycle.next('publish', 'DRAFT')).toBe('PUBLISHED');
    expect(EventLifecycle.next('cancel', 'PUBLISHED')).toBe('CANCELLED');
    expect(EventLifecycle.next('complete', 'PUBLISHED')).toBe('COMPLETED');
  });

  it('keeps the status for postponing and editing', () => {
    expect(EventLifecycle.next('postpone', 'PUBLISHED')).toBe('PUBLISHED');
    expect(EventLifecycle.next('update', 'DRAFT')).toBe('DRAFT');
  });

  it('refuses a transition that is not allowed', () => {
    expect(() => EventLifecycle.next('cancel', 'DRAFT')).toThrow(
      expect.objectContaining({ code: 'invalid-event-state', kind: 'conflict' }),
    );
  });

  it('knows which statuses are public, on sale and final', () => {
    expect(
      EVENT_STATUSES.map((s) => [
        s,
        EventLifecycle.isPublic(s),
        EventLifecycle.isOnSale(s),
        EventLifecycle.isFinal(s),
      ]),
    ).toEqual([
      ['DRAFT', false, false, false],
      ['PUBLISHED', true, true, false],
      ['COMPLETED', true, false, true],
      ['CANCELLED', true, false, true],
    ]);
  });
});
