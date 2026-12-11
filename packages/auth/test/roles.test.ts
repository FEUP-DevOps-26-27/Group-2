import { describe, expect, it } from 'vitest';
import { ALL_ROLES, parseRoles } from '../src/index.js';

describe('parseRoles', () => {
  it('splits a comma-separated string and trims', () => {
    expect(parseRoles('client,promoter')).toEqual(['client', 'promoter']);
    expect(parseRoles(' client , promoter ,, ')).toEqual(['client', 'promoter']);
  });

  it('accepts an array of strings and drops the rest', () => {
    expect(parseRoles(['client', ' admin ', '', 3, null])).toEqual(['client', 'admin']);
  });

  it.each([undefined, null, 42, {}, true, ''])('yields no roles for %j', (claim) => {
    expect(parseRoles(claim)).toEqual([]);
  });

  it('lists the four roles of Users', () => {
    expect(ALL_ROLES).toEqual(['client', 'promoter', 'venue-manager', 'admin']);
  });
});
