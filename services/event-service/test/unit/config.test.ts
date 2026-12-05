import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { createLogger } from '../../src/shared/logger.js';

describe('loadConfig', () => {
  const DATABASE_URL = 'postgresql://u:p@localhost:5432/event';

  it('applies defaults', () => {
    const config = loadConfig({ DATABASE_URL });
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3002);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.HTTP_TIMEOUT_MS).toBe(3000);
    expect(config.DATABASE_URL).toBe(DATABASE_URL);
  });

  it('coerces numbers and reads optional vars', () => {
    const config = loadConfig({
      DATABASE_URL,
      PORT: '4010',
      HTTP_TIMEOUT_MS: '500',
      PLACES_API_URL: 'http://places:4000',
    });
    expect(config.PORT).toBe(4010);
    expect(config.HTTP_TIMEOUT_MS).toBe(500);
    expect(config.PLACES_API_URL).toBe('http://places:4000');
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('throws a clear error listing invalid vars', () => {
    expect(() => loadConfig({ PORT: 'abc', LOG_LEVEL: 'loud' })).toThrow(
      /Invalid environment variables.*PORT.*LOG_LEVEL/,
    );
  });
});

describe('createLogger', () => {
  it('creates a logger with the requested level', () => {
    expect(createLogger({ level: 'silent', nodeEnv: 'test' }).level).toBe('silent');
  });
});
