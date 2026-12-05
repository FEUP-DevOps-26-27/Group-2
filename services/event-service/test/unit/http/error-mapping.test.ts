import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/adapters/http/app.js';
import { ConcurrencyConflictError } from '../../../src/application/errors.js';
import {
  EventNotFoundError,
  InvalidEventDataError,
  InvalidEventStateError,
  NotEventOwnerError,
} from '../../../src/domain/errors.js';

const errors: Record<string, Error> = {
  validation: new InvalidEventDataError('max-tickets', 'maxTickets must be positive'),
  forbidden: new NotEventOwnerError(),
  notFound: new EventNotFoundError('e1'),
  conflict: new InvalidEventStateError('publish', 'CANCELLED'),
  concurrency: new ConcurrencyConflictError('Event', 'e1'),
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
  ])('%s → %i with type %s', async (kind, status, type) => {
    const res = await request(app).get(`/err/${kind}`);
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ status, type, detail: errors[kind]!.message });
  });
});
