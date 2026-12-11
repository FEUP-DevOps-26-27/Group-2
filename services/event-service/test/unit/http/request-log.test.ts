import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/adapters/http/app.js';
import { bind, defineRoute } from '../../../src/adapters/http/route.js';

const boom = bind(
  defineRoute({
    operationId: 'boom',
    method: 'get',
    path: '/boom',
    summary: 'always fails',
    tags: ['test'],
    auth: 'public',
    responses: { 200: { description: 'never' } },
  }),
  () => {
    throw new Error('boom');
  },
);

function appWithLog() {
  const lines: { level: number; msg: string; status?: number }[] = [];
  const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(JSON.parse(line)) });
  const app = createApp({ logger, routes: [boom], documentedRoutes: [boom.definition] });
  const requestLine = (status: number) =>
    lines.find((line) => line.msg === 'request' && line.status === status);
  return { app, requestLine };
}

// pino's numeric levels: 30 info, 40 warn, 50 error.
describe('request log level follows the outcome', () => {
  it('2xx is info', async () => {
    const { app, requestLine } = appWithLog();
    await request(app).get('/health/live').expect(200);
    expect(requestLine(200)?.level).toBe(30);
  });

  it('4xx is warn', async () => {
    const { app, requestLine } = appWithLog();
    await request(app).get('/nope').expect(404);
    expect(requestLine(404)?.level).toBe(40);
  });

  it('5xx is error', async () => {
    const { app, requestLine } = appWithLog();
    await request(app).get('/boom').expect(500);
    expect(requestLine(500)?.level).toBe(50);
  });
});
