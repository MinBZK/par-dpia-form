import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Workspace packages from source, so a test run needs no build of them.
  ssr: {
    resolve: { conditions: ['@overheid-assessment/source'] },
  },
  test: {
    setupFiles: ['./test/setup.ts'],
    // Integration tests share a single Postgres DB; running suites serially
    // avoids cross-file interference from TRUNCATE. Within a file, tests still
    // run sequentially by default.
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'backend', sequence: { groupOrder: 0 } } },
      {
        // The tests about saving, once more with DOCUMENTS_ENABLED on. After
        // the project above and not beside it: they share the database.
        extends: true,
        test: {
          name: 'documents',
          include: [
            'test/routes/{answerHeldTwice,assessmentsSaveRace,closeVersion,closeVersionWithState,firstRowAnswer}.test.ts',
            'test/routes/{inputValidation,saveContentGuard,saveOtherType,saveUnrecordedChange,stateLimits}.test.ts',
            'test/routes/{valueFieldOrder,versionCheck,versionClosing,versionNumbering,versionRunning,versionSession}.test.ts',
            'test/cov/routes-assessments.cov.test.ts',
          ],
          env: { DOCUMENTS_ENABLED: 'true' },
          setupFiles: ['./test/documentsSetup.ts'],
          sequence: { groupOrder: 1 },
        },
      },
    ],
    coverage: {
      provider: 'istanbul',
      reporter: ['text', 'html', 'lcov'],
      // Report on every source file, not only the ones a test imports, so
      // 100% genuinely means 100% of the codebase.
      include: ['src/**'],
      exclude: [
        'src/**/*.d.ts',
        'src/index.ts',
        'src/db/migrate.ts',
        'src/db/migrations/**',
      ],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
})
