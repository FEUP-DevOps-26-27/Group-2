import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

export interface BrokerUrls {
  brokerUrl: string;
  brokerG5Url: string;
  brokerAdminUrl: string;
}

const BROKER_DEFINITIONS = fileURLToPath(
  new URL('../../../../deploy/rabbitmq/definitions.json', import.meta.url),
);
const BROKER_CONF = fileURLToPath(
  new URL('../../../../deploy/rabbitmq/rabbitmq.conf', import.meta.url),
);

function withLogin(url: string, username: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
}

// Group 4's definitions (users, permissions, exchanges) are loaded, so tests run under G4's rules.
async function startBroker(): Promise<BrokerUrls> {
  const existing = process.env['TEST_BROKER_URL'];
  let g2: string;
  if (existing) {
    g2 = existing;
  } else {
    broker = await new RabbitMQContainer('rabbitmq:3.13-alpine')
      .withCopyFilesToContainer([
        { source: BROKER_DEFINITIONS, target: '/etc/rabbitmq/dcn-definitions.json' },
        { source: BROKER_CONF, target: '/etc/rabbitmq/conf.d/20-dcn.conf' },
      ])
      .withStartupTimeout(120_000)
      .start();
    g2 = withLogin(
      `amqp://${broker.getHost()}:${broker.getMappedPort(5672)}`,
      'g2-events',
      'local-g2-events-password',
    );
  }
  return {
    brokerUrl: g2,
    brokerG5Url: withLogin(g2, 'g5-places', 'local-g5-places-password'),
    brokerAdminUrl: withLogin(g2, 'dcn_admin', 'local-dev-password'),
  };
}

export async function setup(project: TestProject): Promise<void> {
  if (process.env['SKIP_DB_TESTS'] === '1') {
    project.provide('databaseUrl', '');
    project.provide('brokerUrl', '');
    project.provide('brokerG5Url', '');
    project.provide('brokerAdminUrl', '');
    return;
  }
  const [databaseUrl, urls] = await Promise.all([startDatabase(), startBroker()]);
  project.provide('databaseUrl', databaseUrl);
  project.provide('brokerUrl', urls.brokerUrl);
  project.provide('brokerG5Url', urls.brokerG5Url);
  project.provide('brokerAdminUrl', urls.brokerAdminUrl);
}

export async function teardown(): Promise<void> {
  await Promise.all([container?.stop(), broker?.stop()]);
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    brokerUrl: string;
    brokerG5Url: string;
    brokerAdminUrl: string;
  }
}
