import { repoRootDir } from '../paths';
import { resolveCoreSourceModeDefaults } from '../process/providerSourcePreparation.mjs';
import { prepareServerSharedDepsForRun } from '../process/serverLight';
import { resolveVitestGlobalSetupPaths } from './globalSetupPaths';
import { prepareCliForGlobalSetup } from './prepareCliForGlobalSetup';

export default async function globalSetupCoreFast(): Promise<void> {
  // Test workers and fixtures inherit the lane's source-mode decision.
  Object.assign(process.env, resolveCoreSourceModeDefaults(process.env));
  await prepareCliForGlobalSetup({
    rootDir: repoRootDir(),
    lane: 'core-fast',
    env: process.env,
  });
  await prepareServerSharedDepsForRun({
    testDir: resolveVitestGlobalSetupPaths({ rootDir: repoRootDir(), lane: 'core-fast', env: process.env }).setupDir,
    env: process.env,
  });
}
