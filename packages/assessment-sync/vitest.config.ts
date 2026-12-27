import { defineConfig } from 'vitest/config'

// A run that asks for more cases than the default (see the README) takes
// longer than the half minute a test gets. The random tests take a few seconds
// of that on a slow machine, and finding the shortest failure takes the most.
const exploring = process.env.SYNC_PROPERTY_SEED !== undefined || process.env.SYNC_PROPERTY_RUNS !== undefined

export default defineConfig({
  test: {
    testTimeout: exploring ? 600_000 : 30_000,
    coverage: {
      provider: 'istanbul',
      reporter: ['text', 'html', 'lcov'],
      // Report on every source file, not only the ones a test imports.
      include: ['src/**'],
      exclude: ['src/**/*.d.ts', 'src/index.ts'],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
})
