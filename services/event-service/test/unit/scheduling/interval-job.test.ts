import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { IntervalJob } from '../../../src/adapters/scheduling/interval-job.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const silent = () => pino({ level: 'silent' });

describe('IntervalJob', () => {
  it('runs repeatedly and never overlaps', async () => {
    let running = 0;
    let maxRunning = 0;
    let runs = 0;
    const job = new IntervalJob(
      'test',
      10,
      async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        runs += 1;
        await sleep(30);
        running -= 1;
      },
      silent(),
    );
    job.start();
    await sleep(120);
    await job.stop();

    expect(maxRunning).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
  });

  it('keeps running after the task throws', async () => {
    const logger = silent();
    const error = vi.spyOn(logger, 'error');
    let runs = 0;
    const job = new IntervalJob(
      'flaky',
      10,
      async () => {
        runs += 1;
        throw new Error('boom');
      },
      logger,
    );
    job.start();
    await sleep(80);
    await job.stop();

    expect(runs).toBeGreaterThanOrEqual(2);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ job: 'flaky', err: expect.any(Error) }),
      expect.any(String),
    );
  });

  it('stop waits for the running task', async () => {
    let finished = false;
    let runs = 0;
    let started!: () => void;
    const hasStarted = new Promise<void>((resolve) => (started = resolve));
    const job = new IntervalJob(
      'slow',
      10,
      async () => {
        runs += 1;
        started();
        await sleep(50);
        finished = true;
      },
      silent(),
    );
    job.start();
    await hasStarted;
    await job.stop();

    expect(finished).toBe(true);
    await sleep(40);
    expect(runs).toBe(1);
  });
});
