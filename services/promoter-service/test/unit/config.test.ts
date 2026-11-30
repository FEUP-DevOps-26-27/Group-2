import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({})).toEqual({ NODE_ENV: 'development', PORT: 3001, LOG_LEVEL: 'info' });
  });

  it('coerces PORT and reads overrides', () => {
    const cfg = loadConfig({ PORT: '8080', NODE_ENV: 'production', DATABASE_URL: 'postgres://x' });
    expect(cfg.PORT).toBe(8080);
    expect(cfg.NODE_ENV).toBe('production');
    expect(cfg.DATABASE_URL).toBe('postgres://x');
  });

  it('throws listing invalid variables', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ LOG_LEVEL: 'loud' })).toThrow(/Invalid environment variables/);
  });
});
