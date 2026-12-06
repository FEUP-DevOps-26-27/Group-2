import { defineConfig } from 'vitest/config';
import { sharedTestConfig } from '../vitest.shared.ts';

export default defineConfig({
  test: {
    ...sharedTestConfig,
    coverage: {
      ...sharedTestConfig.coverage,
      exclude: [
        ...(sharedTestConfig.coverage?.exclude ?? []),
        // The entry point only reads PORT and listens.
        'src/main.ts',
        // Needs a real broker: exercised in Compose.
        'src/booking-cancelled-publisher.ts',
      ],
    },
  },
});
