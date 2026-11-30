import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3002),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Optional for now: make each one required when the adapter that uses it exists.
  DATABASE_URL: z.string().min(1).optional(),
  BROKER_URL: z.string().min(1).optional(),
  PROMOTER_SERVICE_URL: z.url().optional(),
  PLACES_API_URL: z.url().optional(),
  TICKETS_API_URL: z.url().optional(),
  REVIEWS_API_URL: z.url().optional(),
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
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
