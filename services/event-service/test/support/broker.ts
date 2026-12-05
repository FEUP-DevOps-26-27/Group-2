import { describe, inject } from 'vitest';

/** `describe` that is skipped when there is no test broker (SKIP_DB_TESTS=1). */
export const describeBroker = describe.skipIf(!inject('brokerUrl'));
