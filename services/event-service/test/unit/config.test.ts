import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { createLogger } from '../../src/shared/logger.js';

describe('loadConfig', () => {
  const DATABASE_URL = 'postgresql://u:p@localhost:5432/event';
  const urls = {
    PROMOTER_SERVICE_URL: 'http://promoter-api:3001',
    PLACES_API_URL: 'http://mocks:4000/places',
    TICKETS_API_URL: 'http://mocks:4000/tickets',
    REVIEWS_API_URL: 'http://mocks:4000/reviews',
  };
  const BROKER_URL = 'amqp://guest:guest@localhost:5672';
  const JWT_ISSUER = 'https://gateway.example/users';
  const valid = { DATABASE_URL, BROKER_URL, JWT_ISSUER, ...urls };

  it('applies defaults', () => {
    const config = loadConfig(valid);
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3002);
    expect(config.INTERNAL_PORT).toBe(3003);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.DATABASE_URL).toBe(DATABASE_URL);
  });

  it('parses a valid env with the four dependency URLs', () => {
    const config = loadConfig({ ...valid, PORT: '4010' });
    expect(config.PORT).toBe(4010);
    expect(config.PROMOTER_SERVICE_URL).toBe(urls.PROMOTER_SERVICE_URL);
    expect(config.PLACES_API_URL).toBe(urls.PLACES_API_URL);
    expect(config.TICKETS_API_URL).toBe(urls.TICKETS_API_URL);
    expect(config.REVIEWS_API_URL).toBe(urls.REVIEWS_API_URL);
  });

  it('no longer has HTTP_TIMEOUT_MS (timeouts are constants in the clients)', () => {
    expect(loadConfig({ ...valid, HTTP_TIMEOUT_MS: '500' })).not.toHaveProperty('HTTP_TIMEOUT_MS');
  });

  it.each(Object.keys(urls))('requires %s', (name) => {
    const env: Record<string, string> = { ...valid };
    delete env[name];
    expect(() => loadConfig(env)).toThrow(new RegExp(name));
  });

  it('reads the internal port', () => {
    expect(loadConfig({ ...valid, INTERNAL_PORT: '4011' }).INTERNAL_PORT).toBe(4011);
  });

  it('requires JWT_ISSUER, as a URL', () => {
    const { JWT_ISSUER: _omitted, ...without } = valid;
    expect(() => loadConfig(without)).toThrow(/JWT_ISSUER/);
    expect(() => loadConfig({ ...valid, JWT_ISSUER: 'gateway' })).toThrow(/JWT_ISSUER/);
    expect(loadConfig(valid).JWT_ISSUER).toBe(JWT_ISSUER);
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({ BROKER_URL, JWT_ISSUER, ...urls })).toThrow(/DATABASE_URL/);
  });

  it('requires BROKER_URL', () => {
    expect(() => loadConfig({ DATABASE_URL, JWT_ISSUER, ...urls })).toThrow(/BROKER_URL/);
  });

  it('accepts a missing OTLP endpoint', () => {
    const config = loadConfig(valid);
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(config.OTEL_SERVICE_NAME).toBeUndefined();
  });

  it('treats an empty OTLP endpoint as unset', () => {
    expect(
      loadConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: '' }).OTEL_EXPORTER_OTLP_ENDPOINT,
    ).toBeUndefined();
  });

  it('accepts an OTLP endpoint URL', () => {
    const config = loadConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://tempo:4318' });
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://tempo:4318');
  });

  it('rejects an OTLP endpoint that is not a URL', () => {
    expect(() => loadConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: 'not a url' })).toThrow(
      /OTEL_EXPORTER_OTLP_ENDPOINT/,
    );
  });

  it('JWT_JWKS_URL is optional; empty counts as unset', () => {
    expect(loadConfig(valid).JWT_JWKS_URL).toBeUndefined();
    expect(loadConfig({ ...valid, JWT_JWKS_URL: '' }).JWT_JWKS_URL).toBeUndefined();
    const url = 'http://host.docker.internal:8080/.well-known/jwks.json';
    expect(loadConfig({ ...valid, JWT_JWKS_URL: url }).JWT_JWKS_URL).toBe(url);
  });

  it('rejects a JWT_JWKS_URL that is not a URL', () => {
    expect(() => loadConfig({ ...valid, JWT_JWKS_URL: 'nope' })).toThrow(/JWT_JWKS_URL/);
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
