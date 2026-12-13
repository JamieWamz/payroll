/**
 * For integration suites that build their environment in the describe body:
 * Vitest runs that body even when describe.runIf skips the suite, so without
 * a database it needs a well-formed URL. Nothing ever connects to it.
 */
export const unusedDatabaseUrl =
  'postgresql://unused:unused@127.0.0.1:1/unused-when-the-suite-is-skipped';
