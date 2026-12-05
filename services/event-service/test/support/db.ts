import { describe, inject } from 'vitest';
import { createPrismaClient } from '../../src/adapters/db/prisma-client.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

/** `describe` that is skipped when there is no test database (SKIP_DB_TESTS=1). */
export const describeDb = describe.skipIf(!inject('databaseUrl'));

let client: PrismaClient | undefined;

/** One Prisma client per test file, connected to the test database. */
export function testPrisma(): PrismaClient {
  client ??= createPrismaClient(inject('databaseUrl'));
  return client;
}

export async function truncateAll(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "event", "outbox", "processed_message" RESTART IDENTITY CASCADE',
  );
}
