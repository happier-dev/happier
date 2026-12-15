import { repoRootDir } from '../paths';
import { resolveCoreSlowSourceModeDefaults } from '../process/providerSourcePreparation.mjs';
import { prepareServerSharedDepsForRun } from '../process/serverLight';
import { resolveVitestGlobalSetupPaths } from './globalSetupPaths';
import { prepareCliForGlobalSetup } from './prepareCliForGlobalSetup';

export default async function globalSetupCoreSlow(): Promise<void> {
  // Test workers and fixtures inherit the lane's source-mode decision.
  Object.assign(process.env, resolveCoreSlowSourceModeDefaults(process.env));
  await prepareCliForGlobalSetup({
    rootDir: repoRootDir(),
    lane: 'core-slow',
    env: process.env,
  });
  await prepareServerSharedDepsForRun({
    testDir: resolveVitestGlobalSetupPaths({ rootDir: repoRootDir(), lane: 'core-slow', env: process.env }).setupDir,
    env: process.env,
  });
}
