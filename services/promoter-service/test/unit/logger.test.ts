import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/shared/logger.js';

describe('createLogger', () => {
  it('uses the configured level', () => {
    expect(createLogger({ NODE_ENV: 'test', LOG_LEVEL: 'warn' }).level).toBe('warn');
  });

  it('creates a pretty logger in development', () => {
    expect(createLogger({ NODE_ENV: 'development', LOG_LEVEL: 'silent' }).level).toBe('silent');
  });
});
