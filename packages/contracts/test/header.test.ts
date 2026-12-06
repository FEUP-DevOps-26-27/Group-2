import { describe, expect, it } from 'vitest';
import { messageHeaderSchema } from '../src/header.js';

const valid = {
  messageId: '3f2b8c1e-5d4a-4b6e-9a1c-7e2d9f0a1b2c',
  type: 'EventPublished',
  occuredAt: '2026-11-28T10:00:00Z',
  schemaVersion: 1,
};

describe('messageHeaderSchema', () => {
  it('parses a valid header', () => {
    expect(messageHeaderSchema.parse(valid)).toEqual(valid);
  });

  it('rejects an invalid uuid', () => {
    expect(messageHeaderSchema.safeParse({ ...valid, messageId: 'nope' }).success).toBe(false);
  });

  it('uses the spec spelling occuredAt (spec §4.2), not occurredAt', () => {
    const { occuredAt, ...rest } = valid;
    expect(messageHeaderSchema.safeParse({ ...rest, occurredAt: occuredAt }).success).toBe(false);
  });

  it('rejects an invalid date', () => {
    expect(messageHeaderSchema.safeParse({ ...valid, occuredAt: 'yesterday' }).success).toBe(false);
  });

  it('rejects a non-positive or fractional schemaVersion', () => {
    expect(messageHeaderSchema.safeParse({ ...valid, schemaVersion: 0 }).success).toBe(false);
    expect(messageHeaderSchema.safeParse({ ...valid, schemaVersion: 1.5 }).success).toBe(false);
  });

  it('rejects an empty type', () => {
    expect(messageHeaderSchema.safeParse({ ...valid, type: '' }).success).toBe(false);
  });
});
