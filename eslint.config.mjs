import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Architectural boundary rules below are WARNINGS by design: they guide, they never block a merge.
// Change or remove them via PR (see CONTRIBUTING.md).
const domainForbidden = ['express', '@prisma/client', 'prisma', 'amqplib', 'pulsar-client', 'pino'];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', '**/src/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // Allow intentionally unused args/vars prefixed with "_" (e.g. Express error middleware's `_next`).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Hexagonal rule: the domain depends on nothing outside itself.
    files: ['**/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          paths: domainForbidden.map((name) => ({
            name,
            message: 'Domain code should not depend on frameworks or infrastructure (recommended).',
          })),
          patterns: [
            {
              group: ['**/adapters/**', '**/application/**', '**/main/**'],
              message: 'Domain code should not import adapters, application or main (recommended).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['services/promoter-service/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          patterns: [
            {
              group: ['**/event-service/**'],
              message: 'Services should not import each other (recommended).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['services/event-service/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          patterns: [
            {
              group: ['**/promoter-service/**'],
              message: 'Services should not import each other (recommended).',
            },
          ],
        },
      ],
    },
  },
);
