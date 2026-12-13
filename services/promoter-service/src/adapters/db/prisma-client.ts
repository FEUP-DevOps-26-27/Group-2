import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../../generated/prisma/client.js';
import type { ReadinessCheck } from '../http/app.js';

/** The root client or a transaction client: repositories work with either. */
export type PrismaDb = PrismaClient | Prisma.TransactionClient;

export function createPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

/** `/health/ready` fails while the database cannot answer a trivial query. */
export function databaseReadinessCheck(prisma: PrismaClient): ReadinessCheck {
  return {
    name: 'database',
    check: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
  };
}
