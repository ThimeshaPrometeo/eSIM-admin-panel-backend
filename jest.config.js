// Three projects: unit (next to the code), db (real MySQL, run in band) and e2e (full app, real MySQL).
// DB and e2e suites need the local MySQL (npm run db:up); none of them ever calls Yesim (D90).
const tsJest = ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: { warnOnly: false } }];

/** @type {import('jest').Config} */
module.exports = {
  // The db and e2e suites share databases and seeded accounts: they must run one at a time.
  maxWorkers: 1,
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      roots: ['<rootDir>/src', '<rootDir>/scripts'],
      testMatch: ['**/*.spec.ts'],
      transform: { '^.+\\.ts$': tsJest },
      setupFiles: ['<rootDir>/test/support/set-test-env.ts'],
    },
    {
      displayName: 'db',
      testEnvironment: 'node',
      roots: ['<rootDir>/test/db'],
      testMatch: ['**/*.db-spec.ts'],
      transform: { '^.+\\.ts$': tsJest },
      setupFiles: ['<rootDir>/test/support/set-test-env.ts'],
      globalSetup: '<rootDir>/test/support/db-global-setup.ts',
    },
    {
      displayName: 'e2e',
      testEnvironment: 'node',
      roots: ['<rootDir>/test/e2e'],
      testMatch: ['**/*.e2e-spec.ts'],
      transform: { '^.+\\.ts$': tsJest },
      setupFiles: ['<rootDir>/test/support/set-e2e-env.ts'],
      globalSetup: '<rootDir>/test/support/e2e-global-setup.ts',
      setupFilesAfterEnv: ['<rootDir>/test/support/e2e-timeout.ts'],
    },
  ],
};
