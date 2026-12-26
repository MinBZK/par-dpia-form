import { defineConfig } from 'vitest/config'

// The tests that save over the API and look at what is stored: the state, the
// versions with their edits and hashes, and what is rebuilt from them.
const SAVES = [
  'test/routes/{answerHeldTwice,answerKeyIndex,assessmentsSaveRace,closeVersion,closeVersionWithState}.test.ts',
  'test/routes/{createAssessment,editRuns,firstRowAnswer,inputValidation,saveContentGuard,saveOtherType}.test.ts',
  'test/routes/{saveUnrecordedChange,stateLimits,valueFieldOrder,versionCheck,versionClosing,versionNumbering}.test.ts',
  'test/routes/{versionRebuildBudget,versionRunning,versionSession}.test.ts',
  'test/cov/routes-{assessments,projects}.cov.test.ts',
]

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
      // Those tests once more with documents, and once more with the document in
      // the lead. After the project above and not beside it: they share the
      // database.
      ...[
        { name: 'documents', env: { DOCUMENTS_ENABLED: 'true' }, include: SAVES },
        {
          name: 'document-leads',
          env: { DOCUMENTS_ENABLED: 'true', DOCUMENT_LEADS: 'true' },
          include: [...SAVES, 'test/documents/{saveWithDocuments,twoServers}.test.ts'],
        },
      ].map((project, n) => ({
        extends: true as const,
        test: { ...project, setupFiles: ['./test/documentsSetup.ts'], sequence: { groupOrder: n + 1 } },
      })),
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
