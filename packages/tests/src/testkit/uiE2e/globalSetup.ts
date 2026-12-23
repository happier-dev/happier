import { resolve } from 'node:path';

import { repoRootDir } from '../paths';
import { resolveServerSourceModeDefaults } from '../process/providerSourcePreparation.mjs';
import { prepareServerSharedDepsForRun } from '../process/serverLight';

export default async function globalSetupUiE2e(): Promise<void> {
  Object.assign(process.env, resolveServerSourceModeDefaults(process.env));
  const logsRoot = process.env.HAPPIER_E2E_LOGS_DIR?.trim();
  await prepareServerSharedDepsForRun({
    testDir: logsRoot
      ? resolve(logsRoot, 'playwright-global-setup', 'ui-e2e')
      : resolve(repoRootDir(), '.project', 'tmp', 'playwright-global-setup', 'ui-e2e'),
    env: process.env,
  });
}
