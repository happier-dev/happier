import { join } from 'node:path';
import {
  pinExistingRevisionInstall, prepareRevisionInstall, readRevisionInstallWorkspaceLinks,
  releaseRevisionInstallPins, revisionInstallDir, revisionInstallDiskDemand, REVISION_DEPENDENCIES_MISMATCH_CODE,
} from '../../build/source_revision_install.mjs';
import { inspectDependencyInputs, withDependencyInstallAdmission, withDependencyRefreshLock } from '../proc/dependency_refresh.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';

/** A cold basis lends staging tools under the target writer. The payload
 * mounts the pinned publication after the install grant has been released. */
export async function withBasisDependencyInstall({
  repoDir, workspaceDirs, env, signal, snapshotOnly = false,
  mutation, needsBasis = async () => true, useCurrent,
}, consume) {
  const pins = [];
  const treesRoot = join(resolveStacksStorageRoot(env), 'source-revision-trees');
  const withWriter = (env, signal, action) =>
    withDependencyRefreshLock({ ...mutation, installDir: repoDir, env, signal }, action);
  const prepare = (env, signal, snapshotOnly) => prepareRevisionInstall({
    baseDir: repoDir, treesRoot, workspaceDirs, env, signal, pins, snapshotOnly,
  });
  const targetIdentity = async () => (await inspectDependencyInputs({ installDir: repoDir })).installIdentity;
  const mount = async ({ dir, identity }, custody) =>
    consume(dir, await readRevisionInstallWorkspaceLinks(dir), identity, custody);
  try {
    const warm = await withWriter(env, signal, async custody => {
      if (!await needsBasis()) return { value: await useCurrent() };
      if (snapshotOnly) return { value: await mount(await prepare(env, signal, true), custody) };
      const identity = await targetIdentity();
      const dir = revisionInstallDir(treesRoot, identity);
      if (!await pinExistingRevisionInstall(dir, identity, { pins, signal })) return null;
      return { value: await mount({ dir, identity }, custody) };
    });
    if (warm) return warm.value;
    const installation = await withDependencyInstallAdmission({ installDir: repoDir, env, signal,
      disk: revisionInstallDiskDemand(treesRoot, env) },
      (installEnv, installSignal) => withWriter(installEnv, installSignal,
        async () => await needsBasis() ? await prepare(installEnv, installSignal, false) : null));
    return await withWriter(env, signal, async custody => {
      if (!await needsBasis()) return await useCurrent();
      const identity = await targetIdentity();
      if (installation?.identity !== identity) {
        throw Object.assign(new Error(`The validation basis changed during dependency preparation at ${repoDir}`),
          { code: REVISION_DEPENDENCIES_MISMATCH_CODE });
      }
      return await mount(installation, custody);
    });
  } finally {
    await releaseRevisionInstallPins(pins);
  }
}
