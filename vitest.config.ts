import { defineConfig } from 'vitest/config';

/**
 * Server/contract tests run in the Node environment.
 * UI tests run in jsdom through the official Angular unit-test builder
 * (`ng test`, see the `test` target in angular.json), which uses Vitest.
 */
export default defineConfig({
  test: {
    // S07: `npm run test:server` runs with coverage. Everything under
    // `src/server` must be exercised; services, transport, bus and bootstrap
    // carry a ≥90 % statement threshold. `adapters/linux` stays report-only
    // (real-device code: /dev/input nodes, systemctl, spawns).
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/server/**/*.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        'src/server/services/**': { statements: 90 },
        'src/server/transport/**': { statements: 90 },
        'src/server/bus.ts': { statements: 90 },
        'src/server/bootstrap.ts': { statements: 90 },
      },
    },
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
