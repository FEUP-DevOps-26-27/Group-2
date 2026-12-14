import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  INTERNAL_PORT: z.coerce.number().int().min(1).max(65535).default(3004),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  JWT_ISSUER: z.string().url().default('http://mocks:4000/users'),
  // Where to fetch the signing keys when the issuer URL is not reachable from here (e.g. Group 4's
  // Gateway from inside Docker). Unset: `${JWT_ISSUER}/.well-known/jwks.json` (empty counts as unset).
  JWT_JWKS_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
  // X-Service-Name of Group 3's billing service, the only service that may read a tax ID (design doc Q6).
  BILLING_SERVICE_NAME: z.string().min(1).default('tickets'),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment variables: ${problems}`);
  }
  return result.data;
}
