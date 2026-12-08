import { join } from 'node:path';
import {
  prepareRevisionInstall, readRevisionInstallWorkspaceLinks, releaseRevisionInstallPins, sweepUnreferencedInstalls,
} from '../../build/source_revision_install.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';

/** The caller holds the basis's dependency writer custody while a cold
 * install lends its staging tools. Retain the published install while mounted. */
export async function withBasisDependencyInstall({ repoDir, workspaceDirs, env, signal, beforeInstall }, consume) {
  const pins = [];
  const treesRoot = join(resolveStacksStorageRoot(env), 'source-revision-trees');
  let prepared = false;
  try {
    const installation = await prepareRevisionInstall({
      baseDir: repoDir, treesRoot,
      workspaceDirs, env, signal, pins, beforeInstall,
    });
    const { dir, identity } = installation;
    prepared = installation.prepared;
    return await consume(dir, await readRevisionInstallWorkspaceLinks(dir), identity);
  } finally {
    await releaseRevisionInstallPins(pins);
    if (prepared) {
      try { await sweepUnreferencedInstalls({ treesRoot, signal }); }
      catch (error) { console.error(`[source-revision] install retention failed: ${error.code ?? error.message}`); }
    }
  }
}
