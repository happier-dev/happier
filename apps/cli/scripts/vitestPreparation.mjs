/** Shared by CLI global setup and executor admission. */
export function isCliTestBuildSkipped(env = process.env) {
  const value = env.HAPPIER_CLI_TEST_SKIP_BUILD;
  return typeof value === 'string' && ['1', 'true', 'yes'].includes(value.trim().toLowerCase());
}

export const CLI_IN_MEMORY_VITEST_CONFIG = 'vitest.inMemory.config.ts';
export const CLI_SOURCE_ONLY_PREPARATION = 'cli-source-only';
export const CLI_SOURCE_ONLY_TESTS_ENV = 'HAPPIER_EXACT_CLI_SOURCE_TESTS';

export function isCliSourceOnlyTestPath(file) {
  // Vitest interprets config include entries as globs. Admit literal entries only.
  return typeof file === 'string' && /^src\/(?:[\w.-]+\/)*[\w.-]+\.test\.ts$/u.test(file)
    && file.split('/').every(part => part !== '.' && part !== '..');
}

/** @returns {string[] | undefined} */
export function readCliSourceOnlyTests(value) {
  if (value === undefined) return;
  const files = JSON.parse(value);
  if (!Array.isArray(files) || !files.length || !files.every(isCliSourceOnlyTestPath)) {
    throw new Error('Invalid exact CLI source test selection');
  }
  return files;
}

