import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3002),
  // Second listener, never published to the internet: the services call it with X-Service-Name.
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65535).default(3003),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().min(1),
  BROKER_URL: z.string().min(1),
  // The other services. Timeouts and breaker settings are constants in adapters/clients/.
  PROMOTER_SERVICE_URL: z.url(),
  PLACES_API_URL: z.url(),
  TICKETS_API_URL: z.url(),
  REVIEWS_API_URL: z.url(),

  // Issuer (`iss`) of the user tokens: Group 4's API Gateway URL. Its keys are read from
  // `${JWT_ISSUER}/.well-known/jwks.json`.
  JWT_ISSUER: z.url(),
  // Where to fetch those keys when the issuer's host is not reachable from here (e.g. G4's local
  // Gateway from inside Docker). Unset: `${JWT_ISSUER}/.well-known/jwks.json` (an empty value counts as unset).
  JWT_JWKS_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),

  // Tracing is off unless the OTLP endpoint is set (an empty value counts as unset).
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  OTEL_SERVICE_NAME: z.string().min(1).optional(),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(env)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment variables: ${problems}`);
  }
  return result.data;
}
