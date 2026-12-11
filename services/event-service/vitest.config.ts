import { defineConfig } from 'vitest/config';
import { sharedTestConfig } from '../../vitest.shared.ts';

export default defineConfig({
  test: {
    ...sharedTestConfig,
    // Starts one PostgreSQL (Testcontainers) for the run; SKIP_DB_TESTS=1 skips database tests.
    globalSetup: ['test/support/postgres.ts'],
    // Test files share one database and truncate it: run them one at a time.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Type tests (`*.test-d.ts`, expectTypeOf): `npm test` fails when route handler types regress.
    // Their tsconfig adds them to `src` (the build tsconfig compiles `src` only).
    typecheck: {
      enabled: true,
      include: ['test/**/*.test-d.ts'],
      tsconfig: './tsconfig.type-tests.json',
    },
  },
});
