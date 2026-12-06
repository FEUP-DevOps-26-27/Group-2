import { execSync } from 'node:child_process';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import type { TestProject } from 'vitest/node';

// Vitest globalSetup: one PostgreSQL (migrations applied) and one RabbitMQ for the whole run.
//   SKIP_DB_TESTS=1        → no database and no broker; their tests are skipped (unit tests still run).
//   TEST_DATABASE_URL=...  → use an existing database instead of starting a container.
//   TEST_BROKER_URL=...    → use an existing broker instead of starting a container.
let container: StartedPostgreSqlContainer | undefined;
let broker: StartedRabbitMQContainer | undefined;

async function startDatabase(): Promise<string> {
  let url = process.env['TEST_DATABASE_URL'];
  if (!url) {
    container = await new PostgreSqlContainer('postgres:17-alpine').start();
    url = container.getConnectionUri();
  }
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'ignore',
  });
  return url;
}

async function startBroker(): Promise<string> {
  const existing = process.env['TEST_BROKER_URL'];
  if (existing) return existing;
  broker = await new RabbitMQContainer('rabbitmq:4-alpine').start();
  return broker.getAmqpUrl();
}

export async function setup(project: TestProject): Promise<void> {
  if (process.env['SKIP_DB_TESTS'] === '1') {
    project.provide('databaseUrl', '');
    project.provide('brokerUrl', '');
    return;
  }
  const [databaseUrl, brokerUrl] = await Promise.all([startDatabase(), startBroker()]);
  project.provide('databaseUrl', databaseUrl);
  project.provide('brokerUrl', brokerUrl);
}

export async function teardown(): Promise<void> {
  await Promise.all([container?.stop(), broker?.stop()]);
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    brokerUrl: string;
  }
}
