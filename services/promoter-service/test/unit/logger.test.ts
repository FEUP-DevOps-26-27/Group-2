import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/shared/logger.js';

describe('createLogger', () => {
  it('uses the configured level', () => {
    expect(createLogger({ level: 'warn', nodeEnv: 'test' }).level).toBe('warn');
  });

  it('creates a pretty logger in development', () => {
    expect(createLogger({ level: 'silent', nodeEnv: 'development' }).level).toBe('silent');
  });
});
