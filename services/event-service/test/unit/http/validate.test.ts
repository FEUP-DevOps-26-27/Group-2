import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  input,
  queryBoolean,
  queryInteger,
  validate,
} from '../../../src/adapters/http/validate.js';
import { appWith, rawRoute } from '../../support/raw-routes.js';

const app = appWith(
  { logger: pino({ level: 'silent' }) },
  rawRoute(
    'post',
    '/things/:id',
    validate({
      params: z.object({ id: z.uuid() }),
      body: z.object({ title: z.string().min(1), maxTickets: z.number().int().positive() }),
    }),
    (_req, res) => {
      res.json(input(res));
    },
  ),
  rawRoute(
    'get',
    '/things',
    validate({
      query: z.object({
        page: queryInteger.pipe(z.number().min(1)).default(1),
        include: queryBoolean.default(false),
      }),
    }),
    (_req, res) => {
      res.json(input(res).query);
    },
  ),
);

const ID = '3f2b8c1e-5d4a-4b6e-9a1c-7e2d9f0a1b2c';

describe('validate', () => {
  it('passes typed input to the handler', async () => {
    const res = await request(app).post(`/things/${ID}`).send({ title: 'x', maxTickets: 5 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ params: { id: ID }, body: { title: 'x', maxTickets: 5 } });
  });

  it('rejects an invalid body with 400 and the failing paths', async () => {
    const res = await request(app).post(`/things/${ID}`).send({ title: '', maxTickets: 0 });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.errors.map((e: { path: string }) => e.path).sort()).toEqual([
      'body.maxTickets',
      'body.title',
    ]);
  });

  it('rejects invalid params', async () => {
    const res = await request(app).post('/things/not-a-uuid').send({ title: 'x', maxTickets: 1 });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].path).toBe('params.id');
  });

  it('rejects bad query: wrong type and repeated keys', async () => {
    const bad = await request(app).get('/things?page=abc');
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].path).toBe('query.page');
    expect((await request(app).get('/things?page=1&page=2')).status).toBe(400);
  });

  it.each(['0x10', '1e1', ' 5 ', '-1', '1.5', ''])(
    'rejects %j as a query integer (no silent coercion)',
    async (raw) => {
      const res = await request(app).get(`/things?page=${encodeURIComponent(raw)}`);
      expect(res.status).toBe(400);
    },
  );

  it('accepts a plain decimal query integer', async () => {
    expect((await request(app).get('/things?page=12')).body).toEqual({ page: 12, include: false });
  });

  it('applies query defaults', async () => {
    expect((await request(app).get('/things')).body).toEqual({ page: 1, include: false });
  });

  it('accepts strict query booleans and rejects anything else', async () => {
    expect((await request(app).get('/things?include=true')).body).toEqual({
      page: 1,
      include: true,
    });
    expect((await request(app).get('/things?include=false')).body).toEqual({
      page: 1,
      include: false,
    });
    expect((await request(app).get('/things?include=1')).status).toBe(400);
    expect((await request(app).get('/things?include=yes')).status).toBe(400);
  });
});
