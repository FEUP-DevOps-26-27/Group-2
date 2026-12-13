import { beforeEach, describe, expect, it } from 'vitest';
import { CancelEvent } from '../../../src/application/commands/cancel-event.js';
import { ConcurrencyConflictError } from '../../../src/application/errors.js';
import { IntegrationEventMapper } from '../../../src/application/integration-events.js';
import {
  EventNotFoundError,
  InvalidEventDataError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import { CancellationReason } from '../../../src/domain/event-lifecycle.js';
import { aDraft, anEvent } from '../../support/events.js';
import { InMemoryEvents } from '../../support/fakes.js';

describe('CancelEvent', () => {
  const published = anEvent();
  let store: InMemoryEvents;
  let command: CancelEvent;

  const setup = (...events: ReturnType<typeof anEvent>[]) => {
    store = new InMemoryEvents(...events);
    command = new CancelEvent(store.unitOfWork(), new IntegrationEventMapper());
  };

  beforeEach(() => {
    setup(published);
  });

  it('cancels a PUBLISHED event and writes EventCancelled to the outbox', async () => {
    await command.execute(published.eventId, 'promoter-1', '  Artist ill  ');

    const saved = store.get(published.eventId);
    expect(saved.status).toBe('CANCELLED');
    expect(saved.version).toBe(1);
    expect(store.outbox).toHaveLength(1);
    expect(store.outbox[0]).toMatchObject({
      type: 'EventCancelled',
      routingKey: 'EventCancelled',
      payload: {
        type: 'EventCancelled',
        payload: {
          eventId: published.eventId,
          reason: 'Artist ill',
          reservationId: published.reservationId,
        },
      },
    });
  });

  it('404 when the event does not exist', async () => {
    await expect(command.execute('missing', 'promoter-1', 'Artist ill')).rejects.toThrow(
      EventNotFoundError,
    );
    expect(store.outbox).toHaveLength(0);
  });

  it('403 when the caller is not the owner', async () => {
    await expect(command.execute(published.eventId, 'other', 'Artist ill')).rejects.toThrow(
      NotEventOwnerError,
    );
    expect(store.get(published.eventId).status).toBe('PUBLISHED');
    expect(store.outbox).toHaveLength(0);
  });

  it.each([
    ['DRAFT', aDraft()],
    ['COMPLETED', anEvent({ status: 'COMPLETED' })],
    ['CANCELLED', anEvent({ status: 'CANCELLED' })],
  ])('409 when the event is %s', async (_label, event) => {
    setup(event);
    await expect(command.execute(event.eventId, 'promoter-1', 'Artist ill')).rejects.toThrow(
      InvalidEventStateError,
    );
    expect(store.updateCount).toBe(0);
    expect(store.outbox).toHaveLength(0);
  });

  it('400 for an empty or oversized reason', async () => {
    await expect(command.execute(published.eventId, 'promoter-1', '   ')).rejects.toThrow(
      InvalidEventDataError,
    );
    await expect(
      command.execute(
        published.eventId,
        'promoter-1',
        'a'.repeat(CancellationReason.MAX_LENGTH + 1),
      ),
    ).rejects.toThrow(InvalidEventDataError);
    expect(store.updateCount).toBe(0);
    expect(store.outbox).toHaveLength(0);
  });

  it('propagates ConcurrencyConflictError without writing to the outbox', async () => {
    store.updateFailure = new ConcurrencyConflictError('Event', published.eventId);
    await expect(command.execute(published.eventId, 'promoter-1', 'Artist ill')).rejects.toThrow(
      ConcurrencyConflictError,
    );
    expect(store.outbox).toHaveLength(0);
  });
});
