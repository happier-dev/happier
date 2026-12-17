import { join } from 'node:path';
import {
  prepareRevisionInstall, readRevisionInstallWorkspaceLinks, releaseRevisionInstallPins,
} from '../../build/source_revision_install.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';

/** The caller holds the basis's dependency writer custody while a cold
 * install lends its staging tools. Retain the published install while mounted. */
export async function withBasisDependencyInstall({ repoDir, workspaceDirs, env, signal, beforeInstall, snapshotOnly }, consume) {
  const pins = [];
  const treesRoot = join(resolveStacksStorageRoot(env), 'source-revision-trees');
  try {
    const installation = await prepareRevisionInstall({
      baseDir: repoDir, treesRoot,
      workspaceDirs, env, signal, pins, beforeInstall, snapshotOnly,
    });
    const { dir, identity } = installation;
    return await consume(dir, await readRevisionInstallWorkspaceLinks(dir), identity);
  } finally {
    await releaseRevisionInstallPins(pins);
  }
}
