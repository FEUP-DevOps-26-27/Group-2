import type { Logger } from '../../shared/logger.js';

/**
 * Runs `task` repeatedly, waiting `intervalMs` after each run settles, so runs never overlap.
 * A throwing task is logged and the schedule continues.
 */
export class IntervalJob {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly task: () => Promise<unknown>,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.run();
  }

  /** No new runs; resolves when a running task has settled. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private run(): void {
    this.running = (async () => {
      try {
        await this.task();
      } catch (err) {
        this.logger.error({ job: this.name, err }, 'Scheduled job failed');
      }
    })().then(() => {
      this.running = undefined;
      if (!this.stopped) this.timer = setTimeout(() => this.run(), this.intervalMs);
    });
  }
}
