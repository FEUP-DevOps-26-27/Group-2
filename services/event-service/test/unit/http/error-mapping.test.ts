import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/adapters/http/app.js';
import {
  ConcurrencyConflictError,
  DependencyUnavailableError,
  PlacesRefusedError,
} from '../../../src/application/errors.js';
import {
  EventNotFoundError,
  InvalidEventDataError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';
import { Prisma } from '../../../src/generated/prisma/client.js';

const errors: Record<string, Error> = {
  validation: new InvalidEventDataError('max-tickets', 'maxTickets must be positive'),
  forbidden: new NotEventOwnerError(),
  notFound: new EventNotFoundError('e1'),
  conflict: new InvalidEventStateError('publish', 'CANCELLED'),
  concurrency: new ConcurrencyConflictError('Event', 'e1'),
  dependency: new DependencyUnavailableError('places'),
  placesConflict: new PlacesRefusedError('conflict', 'days-taken', 'The venue is taken'),
  placesUnprocessable: new PlacesRefusedError('unprocessable', 'unknown-venue', 'No such venue'),
  uniqueViolation: new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: Prisma.prismaVersion.client,
  }),
  transactionUnavailable: new Prisma.PrismaClientKnownRequestError('Transaction API error', {
    code: 'P2028',
    clientVersion: Prisma.prismaVersion.client,
  }),
};

const app = createApp({
  logger: pino({ level: 'silent' }),
  registerRoutes: (a) => {
    a.get('/err/:kind', (req) => {
      throw errors[req.params.kind]!;
    });
  },
});

describe('error mapping', () => {
  it.each([
    ['validation', 400, 'urn:group2:problem:max-tickets'],
    ['forbidden', 403, 'urn:group2:problem:not-event-owner'],
    ['notFound', 404, 'urn:group2:problem:event-not-found'],
    ['conflict', 409, 'urn:group2:problem:invalid-event-state'],
    ['concurrency', 409, 'urn:group2:problem:concurrency-conflict'],
    ['dependency', 503, 'urn:group2:problem:dependency-unavailable'],
    ['placesConflict', 409, 'urn:group2:problem:days-taken'],
    ['placesUnprocessable', 422, 'urn:group2:problem:unknown-venue'],
  ])('%s → %i with type %s', async (kind, status, type) => {
    const res = await request(app).get(`/err/${kind}`);
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ status, type, detail: errors[kind]!.message });
  });

  it('an unavailable dependency is 503 titled Service Unavailable', async () => {
    const res = await request(app).get('/err/dependency');
    expect(res.body.title).toBe('Service Unavailable');
  });

  it('a unique-constraint violation is 409, not 500', async () => {
    const res = await request(app).get('/err/uniqueViolation');
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('urn:group2:problem:already-exists');
  });

  it('a transaction that cannot start or times out is 503, not 500', async () => {
    const res = await request(app).get('/err/transactionUnavailable');
    expect(res.status).toBe(503);
    expect(res.body.type).toBe('urn:group2:problem:database-busy');
  });
});
