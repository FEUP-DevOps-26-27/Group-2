import type { TransactionContext, UnitOfWork } from '../../application/ports.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PrismaEventRepository } from './prisma-event-repository.js';
import { PrismaOutbox } from './prisma-outbox.js';
import { PrismaProcessedMessages } from './prisma-processed-messages.js';

/**
 * One interactive Prisma transaction per `run`: every port in the context writes through the
 * same transaction client, so the event change and its outbox messages commit or roll back
 * together (transactional outbox).
 */
export class PrismaUnitOfWork implements UnitOfWork {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) =>
      work({
        events: new PrismaEventRepository(tx),
        outbox: new PrismaOutbox(tx),
        processedMessages: new PrismaProcessedMessages(tx),
      }),
    );
  }
}
