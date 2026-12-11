import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // SQLite migrations and memory-store fixtures are CPU-heavy during startup.
    // Uncapped workers on high-core hosts make otherwise fast first tests race
    // the 5s timeout, so keep the default suite deterministic.
    maxWorkers: 4,
  },
});
