import { connect, type Channel, type ChannelModel, type ConfirmChannel } from 'amqplib';
import type { ReadinessCheck } from '../http/app.js';
import type { Logger } from '../../shared/logger.js';
import { TOPOLOGY, Topology, type TopologyNames } from './topology.js';

export class BrokerUnavailableError extends Error {
  constructor(message = 'Message broker is not connected') {
    super(message);
    this.name = 'BrokerUnavailableError';
  }
}

export interface BrokerChannels {
  publish: ConfirmChannel;
  consume: Channel;
}

interface Session {
  model: ChannelModel;
  channels: BrokerChannels;
  failed: boolean;
}

/**
 * One AMQP connection that survives broker restarts: it connects in the background, and after
 * any unexpected close/error it reconnects with doubling backoff, re-asserting the topology and
 * re-running every `onConnected` handler, until `close()` is called.
 */
export class RabbitConnection {
  static readonly INITIAL_RETRY_MS = 1_000;
  static readonly MAX_RETRY_MS = 30_000;
  static readonly CONNECT_TIMEOUT_MS = 10_000;

  private readonly initialMs: number;
  private readonly maxMs: number;
  private readonly handlers: Array<(channels: BrokerChannels) => Promise<void>> = [];
  private session: Session | undefined;
  private timer: NodeJS.Timeout | undefined;
  private attempt: Promise<void> | undefined;
  private delayMs: number;
  private started = false;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly logger: Logger,
    retry: { initialMs: number; maxMs: number } = {
      initialMs: RabbitConnection.INITIAL_RETRY_MS,
      maxMs: RabbitConnection.MAX_RETRY_MS,
    },
    private readonly topology: TopologyNames = TOPOLOGY,
  ) {
    this.initialMs = retry.initialMs;
    this.maxMs = retry.maxMs;
    this.delayMs = retry.initialMs;
  }

  /** Runs on every (re)connection, after the topology is asserted. */
  onConnected(handler: (channels: BrokerChannels) => Promise<void>): void {
    this.handlers.push(handler);
  }

  /** Connects in the background and keeps retrying until `close()`. */
  start(): void {
    if (this.started || this.closed) return;
    this.started = true;
    this.runAttempt();
  }

  publishChannel(): ConfirmChannel {
    if (!this.session || this.session.failed) throw new BrokerUnavailableError();
    return this.session.channels.publish;
  }

  isConnected(): boolean {
    return this.session !== undefined && !this.session.failed;
  }

  readinessCheck(): ReadinessCheck {
    return {
      name: 'broker',
      check: async () => {
        if (!this.isConnected()) throw new BrokerUnavailableError();
      },
    };
  }

  /** Stops retrying and closes the connection. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.attempt;
    const session = this.session;
    this.session = undefined;
    if (session) await session.model.close().catch(() => undefined);
  }

  /** @internal test hook: closes the connection as if the network had failed. */
  async dropForTest(): Promise<void> {
    const session = this.session;
    if (!session) return;
    await session.model.close().catch(() => undefined);
    this.onFailure(session, new Error('connection dropped for test'));
  }

  private runAttempt(): void {
    this.timer = undefined;
    if (this.closed || this.attempt) return;
    this.attempt = this.connectOnce()
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn({ err: error }, `broker connection attempt failed: ${reason}`);
        this.scheduleReconnect();
      })
      .finally(() => {
        this.attempt = undefined;
      });
  }

  private async connectOnce(): Promise<void> {
    const model = await connect(this.url, { timeout: RabbitConnection.CONNECT_TIMEOUT_MS });
    // Attached before anything else so an early error cannot go unhandled.
    const session: Session = { model, channels: undefined as never, failed: false };
    this.watch(session, model);
    try {
      const publish = await model.createConfirmChannel();
      const consume = await model.createChannel();
      this.watch(session, publish);
      this.watch(session, consume);
      session.channels = { publish, consume };
      await Topology.assert(publish, this.topology);
      for (const handler of this.handlers) await handler(session.channels);
    } catch (error) {
      session.failed = true;
      await model.close().catch(() => undefined);
      throw error;
    }
    if (this.closed || session.failed) {
      session.failed = true;
      await model.close().catch(() => undefined);
      if (!this.closed) this.scheduleReconnect();
      return;
    }
    this.session = session;
    this.delayMs = this.initialMs;
    this.logger.info('broker connected');
  }

  private watch(session: Session, emitter: ChannelModel | Channel): void {
    emitter.on('error', (error: Error) => this.onFailure(session, error));
    emitter.on('close', () => this.onFailure(session, undefined));
  }

  /** Called for every close/error of a session; only the first one per session acts. */
  private onFailure(session: Session, error: Error | undefined): void {
    if (session.failed) return;
    session.failed = true;
    if (this.closed) return;
    this.logger.warn({ err: error }, 'broker connection lost');
    if (this.session === session) this.session = undefined;
    void session.model.close().catch(() => undefined);
    // While connectOnce is still running it schedules the retry itself (via its catch/tail).
    if (!this.attempt) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.timer) return;
    const delay = this.delayMs;
    this.delayMs = Math.min(this.delayMs * 2, this.maxMs);
    this.timer = setTimeout(() => this.runAttempt(), delay);
  }
}
