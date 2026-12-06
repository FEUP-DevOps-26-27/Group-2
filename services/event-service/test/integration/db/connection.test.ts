import { afterAll, expect, it } from 'vitest';
import { databaseReadinessCheck } from '../../../src/adapters/db/prisma-client.js';
import { describeDb, testPrisma } from '../../support/db.js';

describeDb('database', () => {
  afterAll(() => testPrisma().$disconnect());

  it('readiness check passes against the test database', async () => {
    const check = databaseReadinessCheck(testPrisma());
    expect(check.name).toBe('database');
    await expect(check.check()).resolves.toBeUndefined();
  });

  it.each(['event', 'outbox', 'processed_message'])('table %s exists', async (table) => {
    const rows = await testPrisma().$queryRawUnsafe<{ t: string | null }[]>(
      `SELECT to_regclass('public.${table}')::text AS t`,
    );
    expect(rows[0]?.t).toBe(table);
  });
});
