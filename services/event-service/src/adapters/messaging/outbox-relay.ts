import type { PrismaClient } from '../../generated/prisma/client.js';
import type { ServiceMetrics } from '../observability/metrics.js';
import type { Logger } from '../../shared/logger.js';
import { MessageTracing, type TraceCarrier } from '../observability/tracing.js';
import { BrokerUnavailableError } from './rabbit-connection.js';
import type { MessagePublisher } from './rabbit-publisher.js';

export interface RelayResult {
  published: number;
  failed: number;
}

interface PendingRow {
  id: string;
  type: string;
  routing_key: string;
  payload: unknown;
  attempts: number;
  trace_context: TraceCarrier | null;
}

const MAX_ERROR_LENGTH = 1_000;

/**
 * Publishes pending outbox rows to the broker. The batch is selected `FOR UPDATE SKIP LOCKED` inside
 * one transaction, so concurrent relays never publish the same row. Delivery is at-least-once: a
 * crash after a publish but before the commit republishes the row (consumers are idempotent).
 */
export class OutboxRelay {
  static readonly BATCH_SIZE = 50;
  static readonly BASE_BACKOFF_MS = 1_000;
  static readonly MAX_BACKOFF_MS = 60_000;
  static readonly TRANSACTION_TIMEOUT_MS = 30_000;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly publisher: MessagePublisher,
    private readonly logger: Logger,
    private readonly clock: () => Date = () => new Date(),
    private readonly metrics?: ServiceMetrics,
  ) {
    metrics?.initOutboxPublishes();
  }

  async relayOnce(): Promise<RelayResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const now = this.clock();
        const rows = await tx.$queryRaw<PendingRow[]>`
          SELECT id, type, routing_key, payload, attempts, trace_context
          FROM outbox
          WHERE published_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
          ORDER BY occurred_at
          LIMIT ${OutboxRelay.BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;

        const result: RelayResult = { published: 0, failed: 0 };
        for (const row of rows) {
          try {
            await MessageTracing.publishSpan(row.trace_context, row.type, row.id, (headers) =>
              this.publisher.publish({
                messageId: row.id,
                type: row.type,
                routingKey: row.routing_key,
                body: row.payload,
                headers,
              }),
            );
            await tx.outboxMessage.update({ where: { id: row.id }, data: { publishedAt: now } });
            result.published += 1;
            this.metrics?.recordOutboxPublish('published');
          } catch (err) {
            if (err instanceof BrokerUnavailableError) {
              // Not this row's fault: leave it untouched and stop; the next poll retries.
              this.logger.debug('broker unavailable; relay paused');
              break;
            }
            const delayMs = Math.min(
              OutboxRelay.BASE_BACKOFF_MS * 2 ** row.attempts,
              OutboxRelay.MAX_BACKOFF_MS,
            );
            const message = err instanceof Error ? err.message : String(err);
            await tx.outboxMessage.update({
              where: { id: row.id },
              data: {
                attempts: row.attempts + 1,
                lastError: message.slice(0, MAX_ERROR_LENGTH),
                nextAttemptAt: new Date(now.getTime() + delayMs),
              },
            });
            this.logger.warn(
              { messageId: row.id, type: row.type, attempts: row.attempts + 1, err },
              'Outbox publish failed; will retry',
            );
            result.failed += 1;
            this.metrics?.recordOutboxPublish('failed');
          }
        }
        return result;
      },
      { timeout: OutboxRelay.TRANSACTION_TIMEOUT_MS },
    );
  }
}
