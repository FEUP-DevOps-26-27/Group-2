import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://x' })).toEqual({
      NODE_ENV: 'development',
      PORT: 3001,
      INTERNAL_PORT: 3004,
      LOG_LEVEL: 'info',
      DATABASE_URL: 'postgres://x',
      JWT_ISSUER: 'http://mocks:4000/users',
    });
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
