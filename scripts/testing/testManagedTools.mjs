import { createTestTempDirectory } from './process/temporaryDirectories.mjs';

let temporaryRoot;

/** Runtime packages are execution inputs, not retained test evidence. Reuse
 * the test temporary-root owner so live descendants and exit cleanup keep
 * their existing lifecycle contract. Explicit caller roots remain supported. */
export function resolveTestManagedToolsRoot(env = process.env) {
  if (env.HAPPIER_MANAGED_TOOLS_ROOT?.trim()) return env.HAPPIER_MANAGED_TOOLS_ROOT;
  return temporaryRoot ??= createTestTempDirectory('happier-e2e-tools-').root;
}
