import { describe, expect, it } from 'vitest';
import { HttpPromoterClient } from '../../../src/adapters/clients/promoter-client.js';
import { DependencyUnavailableError } from '../../../src/application/errors.js';
import { FakeTransport } from '../../support/fake-transport.js';

function setup() {
  const transport = new FakeTransport();
  return { transport, client: new HttpPromoterClient(transport) };
}

describe('HttpPromoterClient', () => {
  it('200 -> true, without forwarding the user (the transport adds X-Service-Name)', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 200, body: { anything: 1 } });
    expect(await client.isPromoter('u/1')).toBe(true);
    expect(transport.requests[0]).toEqual({
      method: 'GET',
      path: '/promoters/u%2F1',
    });
  });

  it('404 -> false', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 404, body: null });
    expect(await client.isPromoter('u1')).toBe(false);
  });

  it('unexpected status -> DependencyUnavailableError', async () => {
    const { transport, client } = setup();
    transport.respond({ status: 401, body: null });
    await expect(client.isPromoter('u1')).rejects.toMatchObject({ dependency: 'promoter-service' });
  });

  it('transport error is propagated unchanged', async () => {
    const { transport, client } = setup();
    const failure = new DependencyUnavailableError('promoter-service');
    transport.respond(failure);
    await expect(client.isPromoter('u1')).rejects.toBe(failure);
  });
});
