/**
 * Database integration suites are skipped without TEST_DATABASE_URL
 * (`describe.runIf`), but Vitest still runs a skipped suite's body to collect
 * its tests. Suites that build their environment in that body use this
 * placeholder so collection does not throw. A pg Pool connects lazily and no
 * hook or test of a skipped suite runs, so this address is never contacted.
 */
export const skippedDatabaseUrl = 'postgresql://skipped@127.0.0.1:1/skipped';
