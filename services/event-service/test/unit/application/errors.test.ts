import { describe, expect, it } from 'vitest';
import { ConcurrencyConflictError } from '../../../src/application/errors.js';

describe('ConcurrencyConflictError', () => {
  it('is an Error with a stable code naming the aggregate and id', () => {
    const err = new ConcurrencyConflictError('Event', 'id-1');
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('concurrency-conflict');
    expect(err.message).toContain('Event id-1');
  });
});
