import type { ProcessedMessages } from '../../application/ports.js';
import type { PrismaDb } from './prisma-client.js';

/** Idempotent consumer: a message id can be recorded once; a duplicate delivery returns false. */
export class PrismaProcessedMessages implements ProcessedMessages {
  constructor(private readonly db: PrismaDb) {}

  async markProcessed(messageId: string): Promise<boolean> {
    const { count } = await this.db.processedMessage.createMany({
      data: [{ messageId }],
      skipDuplicates: true,
    });
    return count === 1;
  }
}
