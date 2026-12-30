import { realpathSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';

// Playwright leaves Chromium's sandbox out unless told otherwise. By default GitHub's machines, which are thrown away, have none.
// A test that sets its own launchOptions replaces the shared ones, so it adds this too.
export const browserSandbox = { chromiumSandbox: !process.env.GITHUB_ACTIONS };

// The checkout's dependencies may refresh between the runner and a replacement
// worker. Playwright's test registration state belongs to the executing copy.
export function playwrightRunnerTestApi() {
  const entry = realpathSync(process.argv[1]);
  const manifest = findPackageJSON('playwright', entry);
  if (!manifest) throw new Error('Could not locate the running Playwright installation');
  return createRequire(entry)(join(dirname(manifest), 'test.js'));
}
