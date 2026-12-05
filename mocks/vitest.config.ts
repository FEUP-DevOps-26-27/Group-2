import { defineConfig } from 'vitest/config';
import { sharedTestConfig } from '../vitest.shared.ts';

export default defineConfig({
  test: {
    ...sharedTestConfig,
    coverage: {
      ...sharedTestConfig.coverage,
      // The entry point only reads PORT and listens.
      exclude: [...(sharedTestConfig.coverage?.exclude ?? []), 'src/main.ts'],
    },
  },
});
