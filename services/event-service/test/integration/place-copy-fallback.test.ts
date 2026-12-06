import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMockApp } from '@group2/mocks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ResilientHttpClient } from '../../src/adapters/clients/http-client.js';
import { HttpPlacesClient } from '../../src/adapters/clients/places-client.js';
import { ServiceMetrics } from '../../src/adapters/observability/metrics.js';
import { PlaceCopyRefresh } from '../../src/application/place-copy-refresh.js';
import type { TransactionContext, UnitOfWork } from '../../src/application/ports.js';
import { createLogger } from '../../src/shared/logger.js';
import { anEvent } from '../support/events.js';

// The real Places client and breaker against the mocks app; no database (a fake unit of work).
const PORTO_500 = '11111111-1111-4111-8111-111111111111';
const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

/** Never reached while Places is down; fails loudly if the refresh tries to write. */
class UnusedUnitOfWork implements UnitOfWork {
  run<T>(_work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return Promise.reject(new Error('no write expected'));
  }
}

describe('place copy fallback against the mocks app', () => {
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createMockApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function setup() {
    const metrics = new ServiceMetrics({ collectDefaults: false });
    const http = new ResilientHttpClient({
      dependency: 'places',
      baseUrl: `${origin}/places`,
      timeoutMs: 2_000,
      logger,
      metrics,
      breaker: {
        errorThresholdPercentage: 50,
        volumeThreshold: 2,
        resetTimeoutMs: 60_000,
        rollingCountTimeoutMs: 60_000,
      },
    });
    const refresh = new PlaceCopyRefresh(
      new HttpPlacesClient(http),
      new UnusedUnitOfWork(),
      metrics,
      logger,
    );
    return { metrics, http, refresh };
  }

  const setPlacesFault = (fault: { mode: string; delayMs?: number }) =>
    fetch(`${origin}/__mock/faults/places`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(fault),
    });

  it('Places set to fail: the owner read gets the stored copy and fallbacks_total counts it', async () => {
    const { metrics, refresh } = setup();
    await setPlacesFault({ mode: 'fail' });
    const event = anEvent({ placeId: PORTO_500, placeName: 'Stored name', city: 'Stored city' });

    const result = await refresh.refresh(event);

    expect(result.booking?.placeName).toBe('Stored name');
    const { body } = await metrics.render();
    expect(body).toContain('fallbacks_total{dependency="places",fallback="stored-place-copy"} 1');
  });

  it('breaker open: still the stored copy, answered without waiting for the timeout', async () => {
    const { http, refresh } = setup();
    await setPlacesFault({ mode: 'fail' });
    const event = anEvent({ placeId: PORTO_500, placeName: 'Stored name', city: 'Stored city' });
    for (let i = 0; i < 4; i++) await refresh.refresh(event);
    expect(http.state).toBe('open');
    // Places is now slow: only the open breaker can answer fast.
    await setPlacesFault({ mode: 'slow', delayMs: 2000 });

    const started = performance.now();
    const result = await refresh.refresh(event);

    expect(performance.now() - started).toBeLessThan(100);
    expect(result.booking?.placeName).toBe('Stored name');
  });
});
