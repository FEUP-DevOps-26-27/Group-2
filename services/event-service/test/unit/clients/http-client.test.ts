import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino, type Logger } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RequestContext } from '../../../src/adapters/http/request-context.js';
import {
  ResilientHttpClient,
  type BreakerSettings,
} from '../../../src/adapters/clients/http-client.js';
import { ServiceMetrics } from '../../../src/adapters/observability/metrics.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const BREAKER: BreakerSettings = {
  errorThresholdPercentage: 50,
  volumeThreshold: 2,
  resetTimeoutMs: 200,
  rollingCountTimeoutMs: 1_000,
};

let server: Server;
let baseUrl: string;
let handler: Handler;
let hits: number;
let lastReq: { url: string; headers: IncomingMessage['headers'] };
const pending = new Set<ReturnType<typeof setTimeout>>();

const json =
  (status: number, body: unknown, type = 'application/json'): Handler =>
  (_req, res) => {
    res.writeHead(status, { 'content-type': type });
    res.end(JSON.stringify(body));
  };

const newClient = (
  url = baseUrl,
  timeoutMs = 1_000,
  logger: Logger = pino({ level: 'silent' }),
  metrics?: ServiceMetrics,
  breaker: BreakerSettings = BREAKER,
): ResilientHttpClient =>
  new ResilientHttpClient({
    dependency: 'places',
    baseUrl: url,
    timeoutMs,
    breaker,
    logger,
    ...(metrics ? { metrics } : {}),
  });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  server = createServer((req, res) => {
    hits += 1;
    lastReq = { url: req.url ?? '', headers: req.headers };
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  pending.forEach(clearTimeout);
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  hits = 0;
  handler = json(200, {});
});

describe('ResilientHttpClient', () => {
  it('returns status and parsed JSON for 2xx', async () => {
    handler = json(200, { a: 1 });
    await expect(newClient().request({ method: 'GET', path: '/x' })).resolves.toEqual({
      status: 200,
      body: { a: 1 },
    });
  });

  it('returns 4xx responses without throwing', async () => {
    handler = json(422, { type: 'urn:x' }, 'application/problem+json');
    await expect(newClient().request({ method: 'GET', path: '/x' })).resolves.toEqual({
      status: 422,
      body: { type: 'urn:x' },
    });
  });

  it('returns a null body when the response is empty', async () => {
    handler = (_req, res) => {
      res.writeHead(204).end();
    };
    await expect(newClient().request({ method: 'DELETE', path: '/x' })).resolves.toEqual({
      status: 204,
      body: null,
    });
  });

  it('5xx -> DependencyUnavailableError', async () => {
    handler = json(500, {});
    const err = await newClient()
      .request({ method: 'GET', path: '/x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DependencyUnavailableError);
    expect((err as DependencyUnavailableError).dependency).toBe('places');
  });

  it('slow server -> DependencyUnavailableError within timeout', async () => {
    handler = (_req, res) => {
      pending.add(setTimeout(() => res.end('{}'), 1_000));
    };
    const start = Date.now();
    await expect(
      newClient(baseUrl, 100).request({ method: 'GET', path: '/x' }),
    ).rejects.toBeInstanceOf(DependencyUnavailableError);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('connection refused -> DependencyUnavailableError', async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    await expect(
      newClient(`http://127.0.0.1:${port}`).request({ method: 'GET', path: '/x' }),
    ).rejects.toBeInstanceOf(DependencyUnavailableError);
  });

  it('opens after repeated failures and then fails without calling the server', async () => {
    handler = json(500, {});
    const client = newClient();
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    expect(client.state).toBe('open');
    await expect(client.request({ method: 'GET', path: '/x' })).rejects.toBeInstanceOf(
      DependencyUnavailableError,
    );
    expect(hits).toBe(2);
  });

  it('does not log at warn when the open circuit rejects a call', async () => {
    handler = json(500, {});
    const levels: number[] = [];
    const logger = pino(
      { level: 'debug' },
      { write: (line: string) => levels.push(JSON.parse(line).level) },
    );
    const client = newClient(baseUrl, 1_000, logger);
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    expect(client.state).toBe('open');
    levels.length = 0;
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.every((l) => l < 40)).toBe(true);
  });

  it('half-opens after the reset timeout and closes on success', async () => {
    handler = json(500, {});
    const client = newClient();
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
    expect(client.state).toBe('open');
    await sleep(250);
    handler = json(200, { ok: true });
    await expect(client.request({ method: 'GET', path: '/x' })).resolves.toMatchObject({
      status: 200,
    });
    expect(client.state).toBe('closed');
  });

  it('4xx responses do not open the breaker', async () => {
    handler = json(404, {});
    const client = newClient();
    for (let i = 0; i < 5; i += 1) {
      await client.request({ method: 'GET', path: '/x' });
    }
    expect(client.state).toBe('closed');
  });

  it('sends X-Service-Name and the current X-Request-Id', async () => {
    const client = newClient();
    await RequestContext.run({ requestId: 'req-1' }, () =>
      client.request({ method: 'GET', path: '/x' }),
    );
    expect(lastReq.headers['x-service-name']).toBe('events');
    expect(lastReq.headers['x-request-id']).toBe('req-1');

    await client.request({ method: 'GET', path: '/x' });
    expect(lastReq.headers['x-service-name']).toBe('events');
    expect(lastReq.headers['x-request-id']).toBeUndefined();
  });

  it('forwards the verified Authorization only when the client is told to', async () => {
    const ctx = { requestId: 'req-1', authorization: 'Bearer abc' };
    await RequestContext.run(ctx, () => newClient().request({ method: 'GET', path: '/x' }));
    expect(lastReq.headers.authorization).toBeUndefined();

    const forwarding = new ResilientHttpClient({
      dependency: 'tickets',
      baseUrl,
      timeoutMs: 1_000,
      logger: pino({ level: 'silent' }),
      forwardAuthorization: true,
    });
    await RequestContext.run(ctx, () => forwarding.request({ method: 'GET', path: '/x' }));
    expect(lastReq.headers.authorization).toBe('Bearer abc');
    expect(lastReq.headers['x-service-name']).toBe('events');

    await RequestContext.run({ requestId: 'req-2' }, () =>
      forwarding.request({ method: 'GET', path: '/x' }),
    );
    expect(lastReq.headers.authorization).toBeUndefined();
  });

  it('sends JSON bodies with a content type', async () => {
    let received = '';
    handler = (req, res) => {
      req.on('data', (c: Buffer) => (received += c.toString()));
      req.on('end', () => json(201, { id: 1 })(req, res));
    };
    await newClient().request({ method: 'POST', path: '/x', body: { a: 1 } });
    expect(received).toBe('{"a":1}');
    expect(lastReq.headers['content-type']).toBe('application/json');
  });

  it('builds the query string and drops undefined values', async () => {
    await newClient().request({
      method: 'GET',
      path: '/venues',
      query: { city: 'Porto', days: 2, x: undefined },
    });
    expect(lastReq.url).toBe('/venues?city=Porto&days=2');
  });

  describe('metrics', () => {
    const silent = pino({ level: 'silent' });
    const body = async (m: ServiceMetrics): Promise<string> => (await m.render()).body;

    it('reports closed at construction', async () => {
      const metrics = new ServiceMetrics({ collectDefaults: false });
      newClient(baseUrl, 1_000, silent, metrics);
      const text = await body(metrics);
      expect(text).toContain('circuit_breaker_state{dependency="places"} 0');
      expect(text).toContain('circuit_breaker_opened_total{dependency="places"} 0');
      for (const outcome of ['success', 'failure', 'rejected']) {
        expect(text).toContain(
          `dependency_calls_total{dependency="places",outcome="${outcome}"} 0`,
        );
      }
    });

    it('counts successes and failures', async () => {
      const metrics = new ServiceMetrics({ collectDefaults: false });
      const client = newClient(baseUrl, 1_000, silent, metrics);
      handler = json(200, {});
      await client.request({ method: 'GET', path: '/x' });
      handler = json(503, {});
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      const text = await body(metrics);
      expect(text).toContain('dependency_calls_total{dependency="places",outcome="success"} 1');
      expect(text).toContain('dependency_calls_total{dependency="places",outcome="failure"} 1');
    });

    it('open breaker: state 2 and rejected calls counted', async () => {
      const metrics = new ServiceMetrics({ collectDefaults: false });
      const client = newClient(baseUrl, 1_000, silent, metrics);
      handler = json(500, {});
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      expect(await body(metrics)).toContain('circuit_breaker_state{dependency="places"} 2');
      expect(await body(metrics)).toContain('circuit_breaker_opened_total{dependency="places"} 1');
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      expect(await body(metrics)).toContain(
        'dependency_calls_total{dependency="places",outcome="rejected"} 1',
      );
    });

    it('half-open after reset timeout', async () => {
      const metrics = new ServiceMetrics({ collectDefaults: false });
      const client = newClient(baseUrl, 1_000, silent, metrics, { ...BREAKER, resetTimeoutMs: 50 });
      handler = json(500, {});
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      await client.request({ method: 'GET', path: '/x' }).catch(() => undefined);
      await sleep(60);
      expect(await body(metrics)).toContain('circuit_breaker_state{dependency="places"} 1');
    });
  });
});
