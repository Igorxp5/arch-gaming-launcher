import { defineConfig } from 'vitest/config';

/**
 * Server/contract tests run in the Node environment.
 * UI tests run in jsdom through the official Angular unit-test builder
 * (`ng test`, see the `test` target in angular.json), which uses Vitest.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['tests/server/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'contracts',
          environment: 'node',
          include: ['tests/contracts/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'shell',
          environment: 'node',
          include: ['tests/shell/**/*.test.ts'],
        },
      },
    ],
  },
});
