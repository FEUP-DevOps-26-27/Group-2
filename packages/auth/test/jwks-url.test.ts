import { describe, expect, it } from 'vitest';
import { jwksUrlFor } from '../src/index.js';

describe('jwksUrlFor', () => {
  it('appends the well-known path and ignores trailing slashes', () => {
    expect(jwksUrlFor('https://gw.example/users')).toBe(
      'https://gw.example/users/.well-known/jwks.json',
    );
    expect(jwksUrlFor('https://gw.example/users//')).toBe(
      'https://gw.example/users/.well-known/jwks.json',
    );
  });
});
