import { basename, dirname } from 'node:path';
import { createFileChangeObserver } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import {
  pinExistingRevisionInstall, prepareRevisionInstall, readRevisionInstallWorkspaceLinks,
  releaseRevisionInstallPins, revisionInstallDir, revisionInstallDiskDemand, REVISION_DEPENDENCIES_MISMATCH_CODE,
} from '../../build/source_revision_install.mjs';
import { inspectDependencyInputs, withDependencyInstallAdmission, withDependencyRefreshLock } from '../proc/dependency_refresh.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from '../proc/jsonOwnerFileLock.mjs';
import { basisTreesRoot, isRevisionInstallComplete } from '../../build/source_revision_install_disk.mjs';

/** A cold basis lends staging tools under the target writer. The payload
 * mounts the pinned publication after the install grant has been released. */
export async function withBasisDependencyInstall({
  repoDir, workspaceDirs, env, signal, snapshotOnly = false, ownsCapacity = false,
  snapshotRepo, retainedPins, mutation, needsBasis = async () => true, useCurrent,
}, consume) {
  const pins = retainedPins ?? [];
  const treesRoot = basisTreesRoot(env);
  const withWriter = (env, signal, action, wait = true) =>
    withDependencyRefreshLock({ ...mutation, installDir: repoDir, env, signal, wait }, action);
  const prepare = (env, signal, snapshotOnly) => prepareRevisionInstall({
    repoDir: snapshotRepo, baseDir: repoDir, treesRoot, workspaceDirs, env, signal, pins, snapshotOnly,
  });
  const targetIdentity = async () => (await inspectDependencyInputs({ installDir: repoDir })).installIdentity;
  const mount = async ({ dir, identity }, custody) =>
    consume(dir, await readRevisionInstallWorkspaceLinks(dir), identity, custody);
  const writerBusy = Symbol('replica dependency writer busy');
  const publicationChanged = Symbol('revision installation publication changed');
  const inheritedAdmission = env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT || env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN;
  // A direct slot already holds its share of the worker, so its install never queues.
  const queuesForInstall = !ownsCapacity && !inheritedAdmission && process.platform === 'linux'
    && String(env.HAPPIER_DEV_TARGET_EXECUTION ?? '').trim() === '1';
  let admissionEnv = env;
  try {
    for (;;) {
      const basis = await withWriter(env, signal, async custody => {
        if (!await needsBasis()) return { value: await useCurrent() };
        if (snapshotOnly) return { value: await mount(await prepare(env, signal, true), custody) };
        const identity = await targetIdentity();
        const dir = revisionInstallDir(treesRoot, identity);
        if (!await pinExistingRevisionInstall(dir, identity, { pins, signal })) return { dir, identity };
        return { value: await mount({ dir, identity }, custody) };
      });
      if (basis === undefined) return await useCurrent();
      if ('value' in basis) return basis.value;
      const { dir, identity } = basis;
      const publication = new AbortController();
      const observer = queuesForInstall ? createFileChangeObserver([dirname(dir)], {
        isRelevant: (_directory, name) => name === basename(dir),
      }) : null;
      let installation;
      try {
        // A separate checkout can publish this basis while the install waits
        // for host capacity. Wake the existing pin path on the atomic rename.
        observer?.subscribe(() => publication.abort(publicationChanged));
        if (observer && await isRevisionInstallComplete(dir, identity)) continue;
        const admissionSignal = observer ? AbortSignal.any([signal, publication.signal].filter(Boolean)) : signal;
        const admit = ownsCapacity ? ({ env, signal }, action) => action(env, signal) : withDependencyInstallAdmission;
        installation = await admit({ installDir: repoDir, env: admissionEnv, signal: admissionSignal,
          disk: revisionInstallDiskDemand(treesRoot, env) }, async (installEnv, installSignal) => {
          observer?.close();
          const ownsSlot = !inheritedAdmission && installEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT === String(process.pid);
          let entered = false;
          try {
            return await withWriter(installEnv, installSignal, async () => {
              entered = true;
              return await needsBasis() ? await prepare(installEnv, installSignal, false) : null;
            }, !ownsSlot);
          } catch (error) {
            if (!ownsSlot || entered || error.code !== JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) throw error;
            // End the grant before joining the busy writer's existing wait.
            admissionEnv = { ...env, HAPPIER_COMMIT_GATE_ARRIVED_AT: installEnv.HAPPIER_COMMIT_GATE_ARRIVED_AT };
            return writerBusy;
          }
        });
      } catch (error) {
        if (error !== publicationChanged && error?.cause !== publicationChanged) throw error;
        signal?.throwIfAborted();
        continue;
      } finally {
        observer?.close();
      }
      if (installation === writerBusy) continue;
      return await withWriter(env, signal, async custody => {
        if (!await needsBasis()) return await useCurrent();
        const identity = await targetIdentity();
        if (installation?.identity !== identity) {
          throw Object.assign(new Error(`The validation basis changed during dependency preparation at ${repoDir}`),
            { code: REVISION_DEPENDENCIES_MISMATCH_CODE });
        }
        return await mount(installation, custody);
      });
    }
  } finally {
    if (!retainedPins) await releaseRevisionInstallPins(pins);
  }
}
