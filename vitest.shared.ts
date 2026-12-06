import type { ViteUserConfig } from 'vitest/config';

/**
 * Minimum coverage (%) for lines, branches, functions and statements.
 * This is one of the few things that blocks a merge. To change the bar,
 * edit this one number in a PR.
 */
export const COVERAGE_THRESHOLD = 70;

/** Shared Vitest settings. Each workspace does `defineConfig({ test: sharedTestConfig })`. */
export const sharedTestConfig: NonNullable<ViteUserConfig['test']> = {
  environment: 'node',
  include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
  passWithNoTests: true,
  coverage: {
    provider: 'v8',
    reporter: ['text', 'html', 'lcov', 'json-summary'],
    include: ['src/**/*.ts'],
    // Composition roots, env parsing, type declarations and barrel files hold no logic worth testing.
    exclude: ['src/main/**', 'src/config.ts', 'src/generated/**', '**/*.d.ts', '**/index.ts'],
    thresholds: {
      lines: COVERAGE_THRESHOLD,
      branches: COVERAGE_THRESHOLD,
      functions: COVERAGE_THRESHOLD,
      statements: COVERAGE_THRESHOLD,
    },
  },
};
