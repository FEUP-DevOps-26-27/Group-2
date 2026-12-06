import type { Outbox, OutboxMessage } from '../../application/ports.js';
import { Prisma } from '../../generated/prisma/client.js';
import { MessageTracing } from '../observability/tracing.js';
import type { PrismaDb } from './prisma-client.js';

/** Transactional outbox: messages wait here until the relay (worker) publishes them. */
export class PrismaOutbox implements Outbox {
  constructor(private readonly db: PrismaDb) {}

  async add(messages: OutboxMessage[]): Promise<void> {
    if (messages.length === 0) return;
    const traceContext = MessageTracing.capture() ?? Prisma.DbNull;
    await this.db.outboxMessage.createMany({
      data: messages.map((m) => ({
        id: m.messageId,
        type: m.type,
        routingKey: m.routingKey,
        payload: m.payload as Prisma.InputJsonValue,
        occurredAt: m.occurredAt,
        traceContext,
      })),
    });
  }
}
