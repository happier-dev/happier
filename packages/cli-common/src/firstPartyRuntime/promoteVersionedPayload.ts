import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat } from 'node:fs/promises';

import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import type { FirstPartyComponentId } from './componentCatalog.js';
import { wrapFirstPartyReleaseSourceError } from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';
import { replaceRuntimePayloadTree } from './copyRuntimePayloadTree.js';
import { writeEmbeddedPublicReleaseRingMarker } from './embeddedPublicReleaseRingMarker.js';
import { resolveFirstPartyInstallLayout, resolveFirstPartyVersionInstallPath } from './installLayout.js';
import { EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE } from './installLayoutContract.js';
import { restoreInstalledPayloadStateAfterFailure } from './restoreInstalledPayloadState.js';
import {
  discardInstalledPayloadPointerDirectory,
  isInstalledPayloadPointerDirectory,
  recoverInterruptedPayloadPointerDirectory,
  setAsideInstalledPayloadPointerDirectory,
  syncInstalledPayloadPointer,
} from './syncInstalledPayloadPointer.js';
import { readInstalledVersionMarkers, writeInstalledVersionMarker } from './versionMarkers.js';
import { withFirstPartyPayloadMutationLock } from './withFirstPartyPayloadMutationLock.js';
import { joinPathForPathShape } from '../path/pathShape.js';
import { publishRuntimePayloadPermissions } from './runtimePayloadPermissions.js';

export interface FirstPartyPayloadPromotionResult {
  currentVersionId: string;
  previousVersionId: string | null;
  hadLegacyCurrentInstallWithoutVersionMarkers: boolean;
  versionPath: string;
}

export async function promoteVersionedPayload(params: Readonly<{
  componentId: FirstPartyComponentId;
  versionId: string;
  stagedPayloadPath: string;
  stagedPayloadAlreadyFiltered?: boolean;
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
}>): Promise<FirstPartyPayloadPromotionResult> {
  const layout = resolveFirstPartyInstallLayout({
    componentId: params.componentId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  return await withFirstPartyPayloadMutationLock({
    layout,
    operation: async () => await promoteVersionedPayloadWithoutLock(params),
  });
}

export async function promoteVersionedPayloadWithoutLock(params: Readonly<{
  componentId: FirstPartyComponentId;
  versionId: string;
  stagedPayloadPath: string;
  stagedPayloadAlreadyFiltered?: boolean;
  replaceIncompleteVersion?: boolean;
  beforeActivate?: () => Promise<void>;
  retainReplacedPointerDirectories?: boolean;
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
}>): Promise<FirstPartyPayloadPromotionResult> {
  const layout = resolveFirstPartyInstallLayout({
    componentId: params.componentId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  const versionPath = resolveFirstPartyVersionInstallPath({
    componentId: params.componentId,
    versionId: params.versionId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  await recoverInterruptedPayloadPointerDirectory(layout.currentPath);
  await recoverInterruptedPayloadPointerDirectory(layout.previousPath);
  const currentPointerWasDirectory = await isInstalledPayloadPointerDirectory(layout.currentPath);
  const previousPointerWasDirectory = await isInstalledPayloadPointerDirectory(layout.previousPath);
  const { currentVersionId, previousVersionId } = await readInstalledVersionMarkers(layout);
  const currentPayloadExists = await stat(layout.currentPath)
    .then((entry) => entry.isDirectory())
    .catch(() => false);
  const hadLegacyCurrentInstallWithoutVersionMarkers = !currentVersionId && currentPayloadExists;
  const legacyCurrentBackupPath = process.platform === 'win32' && hadLegacyCurrentInstallWithoutVersionMarkers
    ? joinPathForPathShape(
      layout.installRoot,
      `.current.rollback-${process.pid}-${randomUUID()}`,
    )
    : null;
  let legacyCurrentWasMoved = false;

  await mkdir(layout.installRoot, { recursive: true, mode: 0o711 });
  if (process.platform !== 'win32') await chmod(layout.installRoot, 0o711);
  await mkdir(layout.versionsDir, { recursive: true });
  await replaceRuntimePayloadTree({
    sourcePath: params.stagedPayloadPath,
    destinationPath: versionPath,
    consumeSourcePath: true,
    sourcePathAlreadyFiltered: params.stagedPayloadAlreadyFiltered === true,
    existingDestinationPolicy: params.replaceIncompleteVersion ? 'replace' : 'require-identical',
    onTempReady: async (tempPath) => {
      // Acquired payloads may be read-only, including their existing ring marker.
      if (process.platform !== 'win32') await publishRuntimePayloadPermissions(tempPath);
      await writeEmbeddedPublicReleaseRingMarker({
        payloadRoot: tempPath,
        releaseRing: layout.channel,
      });
      // The 0.2 updater installs a version without these two steps. Finish them there, so
      // installing the same release again is recognized; different bytes are still refused.
      const installedByReleasedUpdater = await stat(versionPath).then((entry) => entry.isDirectory(), () => false)
        && await stat(joinPathForPathShape(versionPath, EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE))
          .then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
      if (installedByReleasedUpdater) {
        if (process.platform !== 'win32') await publishRuntimePayloadPermissions(versionPath);
        await writeEmbeddedPublicReleaseRingMarker({ payloadRoot: versionPath, releaseRing: layout.channel });
      }
    },
  }).catch(async (error) => {
    throw await wrapFirstPartyReleaseSourceError({
      error,
      writeDirectory: layout.versionsDir,
      keepsInstalledVersion: currentPayloadExists || currentVersionId !== null,
    });
  });

  await params.beforeActivate?.();

  let nextPreviousVersionId = previousVersionId;
  try {
    if (currentVersionId && currentVersionId !== params.versionId) {
      const currentVersionPath = resolveFirstPartyVersionInstallPath({
        componentId: params.componentId,
        versionId: currentVersionId,
        channel: params.channel,
        releaseRing: params.releaseRing,
        processEnv: params.processEnv,
      });
      await syncInstalledPayloadPointer({
        layout,
        pointerPath: layout.previousPath,
        versionPath: currentVersionPath,
        retainReplacedDirectory: true,
      });
      await writeInstalledVersionMarker({
        layout,
        marker: 'previous',
        versionId: currentVersionId,
      });
      nextPreviousVersionId = currentVersionId;
    } else if (!currentVersionId) {
      if (previousPointerWasDirectory) {
        await setAsideInstalledPayloadPointerDirectory(layout.previousPath);
      } else {
        await rm(layout.previousPath, { recursive: true, force: true });
      }
      await writeInstalledVersionMarker({ layout, marker: 'previous', versionId: null });
      nextPreviousVersionId = null;
    }

    if (legacyCurrentBackupPath) {
      await rm(legacyCurrentBackupPath, { recursive: true, force: true });
      await rename(layout.currentPath, legacyCurrentBackupPath);
      legacyCurrentWasMoved = true;
    }

    await syncInstalledPayloadPointer({
      layout,
      pointerPath: layout.currentPath,
      versionPath,
      retainReplacedDirectory: true,
    });
    await writeInstalledVersionMarker({
      layout,
      marker: 'current',
      versionId: params.versionId,
    });
  } catch (error) {
    await restoreInstalledPayloadStateAfterFailure({
      layout,
      mutationError: error,
      snapshot: {
        currentVersionId,
        currentPathWasPresent: currentPayloadExists,
        previousVersionId,
        currentPointerWasDirectory,
        previousPointerWasDirectory,
        unversionedCurrentBackupPath: legacyCurrentBackupPath,
        unversionedCurrentWasMoved: legacyCurrentWasMoved,
      },
    });
  }

  if (legacyCurrentBackupPath) {
    await rm(legacyCurrentBackupPath, { recursive: true, force: true });
  }

  if (!params.retainReplacedPointerDirectories) {
    await discardInstalledPayloadPointerDirectory(layout.currentPath);
    await discardInstalledPayloadPointerDirectory(layout.previousPath);
  }

  return {
    currentVersionId: params.versionId,
    previousVersionId: nextPreviousVersionId,
    hadLegacyCurrentInstallWithoutVersionMarkers,
    versionPath,
  };
}
