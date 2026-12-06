import { describe, expect, it } from 'vitest';
import {
  ConcurrencyConflictError,
  DependencyUnavailableError,
  PlacesRefusedError,
} from '../../../src/application/errors.js';

describe('ConcurrencyConflictError', () => {
  it('is an Error with a stable code naming the aggregate and id', () => {
    const err = new ConcurrencyConflictError('Event', 'id-1');
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('concurrency-conflict');
    expect(err.message).toContain('Event id-1');
  });
});

describe('DependencyUnavailableError', () => {
  it('names the dependency and keeps the cause', () => {
    const cause = new Error('boom');
    const err = new DependencyUnavailableError('places', cause);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('dependency-unavailable');
    expect(err.dependency).toBe('places');
    expect(err.cause).toBe(cause);
    expect(err.message).toContain('places');
  });
});

describe('PlacesRefusedError', () => {
  it('exposes the kind, the code and the detail as message', () => {
    const err = new PlacesRefusedError('conflict', 'days-taken', 'Days taken');
    expect(err).toBeInstanceOf(Error);
    expect(err.kind).toBe('conflict');
    expect(err.code).toBe('days-taken');
    expect(err.message).toBe('Days taken');
  });
});
