import { execSync } from 'node:child_process';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

// Vitest globalSetup: one PostgreSQL for the whole test run, with the migrations applied.
//   SKIP_DB_TESTS=1        → no database; database tests are skipped (unit tests still run).
//   TEST_DATABASE_URL=...  → use an existing database instead of starting a container.
let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  if (process.env['SKIP_DB_TESTS'] === '1') {
    project.provide('databaseUrl', '');
    return;
  }
  let url = process.env['TEST_DATABASE_URL'];
  if (!url) {
    container = await new PostgreSqlContainer('postgres:17-alpine').start();
    url = container.getConnectionUri();
  }
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'ignore',
  });
  project.provide('databaseUrl', url);
}

export async function teardown(): Promise<void> {
  await container?.stop();
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
