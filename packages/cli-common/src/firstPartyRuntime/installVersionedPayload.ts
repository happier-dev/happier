import { withDesktopResourceOwnership } from './desktopResourceOwnership.js';
import { randomUUID } from 'node:crypto';
import type { FirstPartyAcquisitionOptions } from './acquisitionProgress.js';
import { existsSync } from 'node:fs';
import { lstat, readdir, realpath, rename } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { FirstPartyComponentId } from './componentCatalog.js';
import { getReleaseRingPublicLabel, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { listInstalledVersionIdsNewestFirst } from './listInstalledVersionIdsNewestFirst.js';
import { promoteVersionedPayloadWithoutLock, type FirstPartyPayloadPromotionResult } from './promoteVersionedPayload.js';
import { MutagenEngineArtifactError } from './mutagenEngineArtifact.js';
import { removeRuntimePayloadPath } from './copyRuntimePayloadTree.js';
import { isValidFirstPartyVersionId } from './installLayoutContract.js';
import { toRuntimeFsPath } from './runtimeFsPath.js';
import { isCanonicalAbsolutePathInsideRoot } from '../path/expandHomeDirPath.js';
import { readInstalledPayloadPointerVersionId } from './syncInstalledPayloadPointer.js';
import { pruneRetainedVersions } from './pruneRetainedVersions.js';
import { warnFirstPartyRetentionAfterInstallFailed } from './retentionWarning.js';
import { readInstalledVersionMarkers } from './versionMarkers.js';
import {
  resolveDefaultReleaseChannelAfterInstall,
  shouldPersistDefaultManagedReleaseChannel,
  writeDefaultManagedReleaseChannel,
} from './defaultReleaseChannelState.js';
import { syncInstalledFirstPartyShims } from './syncInstalledFirstPartyShims.js';
import { resolveInstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';
import {
  captureShimActivationState,
  discardActivationStateSnapshot,
  FirstPartyPayloadStateRestoreIncompleteError,
  restoreShimActivationState,
} from './restoreInstalledPayloadState.js';
import { joinPathForPathShape } from '../path/pathShape.js';
import { compareVersions } from '../update/compareVersions.js';
import { resolveFirstPartyActivationLockTarget, resolveFirstPartyInstallLayout, resolveFirstPartyVersionInstallPath, type FirstPartyInstallLayout } from './installLayout.js';
import { withFirstPartyActivationLock, withFirstPartyPayloadMutationLock } from './withFirstPartyPayloadMutationLock.js';

const isBeforeHappier03 = (version: string): boolean => /^0\.[0-2]\./u.test(version);

/** The caller supplies the installed version for the ring it is about to activate. */
export function describeCliPayloadDowngrade(input: Readonly<{
  installedVersion: string | null;
  candidateVersion: string;
  explicitlyRequested: boolean;
}>): Readonly<{ keepInstalled: boolean; message: string }> | null {
  const { installedVersion, candidateVersion, explicitlyRequested } = input;
  if (!installedVersion || compareVersions(candidateVersion, installedVersion) >= 0) return null;
  if (isBeforeHappier03(candidateVersion) && !isBeforeHappier03(installedVersion)) {
    return { keepInstalled: true, message: 'Going back from Happier 0.3 to 0.2 is not supported; nothing was changed.' };
  }
  return explicitlyRequested
    ? { keepInstalled: false, message: `Installing older Happier CLI ${candidateVersion} over installed ${installedVersion}.` }
    : { keepInstalled: true, message: `Keeping installed Happier CLI ${installedVersion} because ${candidateVersion} is older.` };
}

function readErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null;
  }
  return typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

function normalizePathText(value: string): string {
  return value.replace(/\\/g, '/').toLowerCase();
}

function errorMentionsInstallRoot(error: unknown, layout: FirstPartyInstallLayout): boolean {
  return normalizePathText(formatErrorMessage(error)).includes(normalizePathText(layout.installRoot));
}

function isRecoverableWindowsInstallRootError(error: unknown, layout: FirstPartyInstallLayout): boolean {
  if (process.platform !== 'win32' || !errorMentionsInstallRoot(error, layout)) {
    return false;
  }

  const code = readErrorCode(error);
  if (code === 'ENAMETOOLONG') {
    return true;
  }

  const message = formatErrorMessage(error).toLowerCase();
  if (message.includes('name too long') || message.includes('path too long')) {
    return true;
  }

  return (code === 'EINVAL' || code === 'ENOENT')
    && (message.includes('invalid argument') || message.includes('copyfile') || message.includes('no such file'));
}

async function quarantineWindowsInstallRoot(layout: FirstPartyInstallLayout): Promise<string | null> {
  const installRootExists = await lstat(layout.installRoot)
    .then(() => true)
    .catch((error) => {
      if (readErrorCode(error) === 'ENOENT') {
        return false;
      }
      throw error;
    });

  if (!installRootExists) {
    return null;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}${attempt === 0 ? '' : `-${attempt}`}`;
    const quarantinePath = joinPathForPathShape(
      layout.happyHomeDir,
      `.${layout.installRootName}.corrupt-${suffix}`,
    );

    try {
      await rename(layout.installRoot, quarantinePath);
      return quarantinePath;
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') {
        return null;
      }
      if (readErrorCode(error) === 'EEXIST') {
        continue;
      }
      throw error;
    }
  }

  throw new Error(`Unable to quarantine corrupted install root '${layout.installRoot}' after multiple attempts.`);
}

function resolvePathRelativeToInstallRoot(params: Readonly<{
  absolutePath: string;
  installRoot: string;
}>): string | null {
  const normalizedInstallRoot = normalizePathText(params.installRoot).replace(/\/+$/, '');
  const normalizedAbsolutePath = normalizePathText(params.absolutePath);
  const prefix = `${normalizedInstallRoot}/`;
  if (!normalizedAbsolutePath.startsWith(prefix)) {
    return null;
  }
  const absolutePathWithoutDrive = params.absolutePath.replace(/^[a-zA-Z]:[\\/]/, '');
  const installRootWithoutDrive = params.installRoot.replace(/^[a-zA-Z]:[\\/]/, '');
  const normalizedInstallRootWithoutDrive = normalizePathText(installRootWithoutDrive).replace(/\/+$/, '');
  const normalizedAbsolutePathWithoutDrive = normalizePathText(absolutePathWithoutDrive);
  const prefixWithoutDrive = `${normalizedInstallRootWithoutDrive}/`;
  if (!normalizedAbsolutePathWithoutDrive.startsWith(prefixWithoutDrive)) {
    return null;
  }
  return absolutePathWithoutDrive.slice(installRootWithoutDrive.length).replace(/^[/\\]+/, '');
}

async function resolveWindowsRetryPayloadRoot(params: Readonly<{
  desktopBundleId?: string;
  componentId: FirstPartyComponentId;
  versionId: string;
  payloadRoot: string;
  payloadRootAlreadyFiltered?: boolean;
  /**
   * The user explicitly chose this channel as the default `happier` command (the official
   * installer's `--channel`). Without it an install never takes the default away from another
   * channel that is already installed — see `resolveDefaultReleaseChannelAfterInstall`.
   */
  selectAsDefaultReleaseChannel?: boolean;
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
  layout: FirstPartyInstallLayout;
  quarantinedInstallRoot: string | null;
}>): Promise<string> {
  if (!params.quarantinedInstallRoot) {
    return params.payloadRoot;
  }
  const sourcePayloadExists = await lstat(params.payloadRoot)
    .then((entry) => entry.isDirectory())
    .catch(() => false);
  if (sourcePayloadExists) {
    return params.payloadRoot;
  }

  const expectedVersionPath = resolveFirstPartyVersionInstallPath({
    componentId: params.componentId,
    versionId: params.versionId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  const relativeVersionPath = resolvePathRelativeToInstallRoot({
    absolutePath: expectedVersionPath,
    installRoot: params.layout.installRoot,
  });
  if (!relativeVersionPath) {
    return params.payloadRoot;
  }

  const relocatedVersionPath = joinPathForPathShape(
    params.quarantinedInstallRoot,
    relativeVersionPath,
  );
  const relocatedPayloadExists = await lstat(relocatedVersionPath)
    .then((entry) => entry.isDirectory())
    .catch(() => false);
  if (relocatedPayloadExists) {
    return relocatedVersionPath;
  }
  return params.payloadRoot;
}

type VersionedPayloadInstallParams = VersionedPayloadActivationParams & Readonly<{
  validateExistingPayload?: (payloadRoot: string) => unknown;
}>;

export async function installVersionedPayload(params: VersionedPayloadInstallParams): Promise<FirstPartyPayloadPromotionResult> {
  params.signal?.throwIfAborted();
  const layout = resolveFirstPartyInstallLayout({
    componentId: params.componentId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  // Components with command shims or the default-channel record also write the home-wide
  // activation domain (`<home>/bin`, the default-channel record), so they hold its lock too.
  const writesSharedActivationState = layout.installShims.length > 0 || shouldPersistDefaultManagedReleaseChannel(params.componentId, layout.channel);
  return await withFirstPartyPayloadMutationLock({
    layout,
    operation: async () => writesSharedActivationState
      ? await withFirstPartyActivationLock({
        activationLockTarget: resolveFirstPartyActivationLockTarget(layout),
        happyHomeDir: layout.happyHomeDir,
        operation: async () => await installVersionedPayloadWithLockHeld(params, layout),
      })
      : await installVersionedPayloadWithLockHeld(params, layout),
  });
}

async function installVersionedPayloadWithLockHeld(
  params: VersionedPayloadInstallParams,
  layout: FirstPartyInstallLayout,
): Promise<FirstPartyPayloadPromotionResult> {
  // Cancellation while waiting for the mutation lock must not start promotion.
  params.signal?.throwIfAborted();
  // Only a positively identified incomplete engine may replace the pinned version.
  // Read errors here must surface before Windows install-root recovery can act on them.
  const replaceIncompleteVersion = params.componentId === 'mutagen-engine' && params.validateExistingPayload
    ? await isIncompleteMutagenVersion(resolveFirstPartyVersionInstallPath(params), params.validateExistingPayload)
    : false;
  const install = async (): Promise<FirstPartyPayloadPromotionResult> => {
    try {
      return await installVersionedPayloadOnce(params, replaceIncompleteVersion);
    } catch (error) {
      if (!isRecoverableWindowsInstallRootError(error, layout)) {
        throw error;
      }

      const quarantinedInstallRoot = await quarantineWindowsInstallRoot(layout);
      const retryPayloadRoot = await resolveWindowsRetryPayloadRoot({
        ...params,
        layout,
        quarantinedInstallRoot,
      });
      return await installVersionedPayloadOnce({
        ...params,
        payloadRoot: retryPayloadRoot,
      }, replaceIncompleteVersion);
    }
  };
  if (params.componentId !== 'happier-cli') return await install();
  return await withDesktopResourceOwnership({
    resourcePath: layout.installRoot,
    bundleId: params.desktopBundleId,
    operation: async () => {
      const exists = await lstat(layout.installRoot).then(() => true).catch((error: unknown) => {
        if (readErrorCode(error) === 'ENOENT') return false;
        throw error;
      });
      return { value: await install(), created: !exists };
    },
  });
}

async function isIncompleteMutagenVersion(
  versionPath: string,
  validatePayload: NonNullable<VersionedPayloadInstallParams['validateExistingPayload']>,
): Promise<boolean> {
  const exists = await lstat(versionPath).then(() => true).catch((error: unknown) => {
    if (readErrorCode(error) === 'ENOENT') return false;
    throw error;
  });
  if (!exists) return false;
  try {
    await validatePayload(versionPath);
    return false;
  } catch (error) {
    if (error instanceof MutagenEngineArtifactError && error.code === 'mutagen_engine_artifact_incomplete') {
      return true;
    }
    throw error;
  }
}

type VersionedPayloadActivationParams = FirstPartyAcquisitionOptions & Readonly<{
  beforeActivate?: () => Promise<void>;
  desktopBundleId?: string;
  componentId: FirstPartyComponentId;
  versionId: string;
  payloadRoot: string;
  payloadRootAlreadyFiltered?: boolean;
  /**
   * The user explicitly chose this channel as the default `happier` command (the official
   * installer's `--channel`). Without it an install never takes the default away from another
   * channel that is already installed — see `resolveDefaultReleaseChannelAfterInstall`.
   */
  selectAsDefaultReleaseChannel?: boolean;
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
}>;

async function installVersionedPayloadOnce(
  params: VersionedPayloadActivationParams,
  replaceIncompleteVersion: boolean,
): Promise<FirstPartyPayloadPromotionResult> {
  const promotion = await activateVersionedPayload(params, replaceIncompleteVersion);
  await pruneInstalledVersions({
    componentId: params.componentId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
    currentVersionId: promotion.currentVersionId,
    previousVersionId: promotion.previousVersionId,
    onWarning: params.onWarning,
  }).catch(() => warnFirstPartyRetentionAfterInstallFailed(params.onWarning));
  return promotion;
}

// Match only the temporary version directory produced by replaceRuntimePayloadTree.
const INTERRUPTED_COPY_NAME = /^\.(.+)\.tmp-([1-9][0-9]{0,9})-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The caller holds the root's mutation lock, so no other installer is staging here. */
async function removeInterruptedVersionCopies(versionsDir: string, incomingPath: string): Promise<boolean> {
  const entries = await readdir(toRuntimeFsPath(versionsDir), { withFileTypes: true }).catch((error: unknown) => {
    if (readErrorCode(error) === 'ENOENT') return [];
    throw error;
  });
  const abandoned = entries.filter((entry) => {
    const match = entry.isDirectory() ? INTERRUPTED_COPY_NAME.exec(entry.name) : null;
    return match && isValidFirstPartyVersionId(match[1]) && Number(match[2]) <= 0x7fff_ffff;
  });
  if (abandoned.length === 0) return true;

  // An explicitly supplied stage can itself be inside the versions directory.
  if (isCanonicalAbsolutePathInsideRoot(versionsDir, resolve(incomingPath))) return true;
  const [physicalVersions, physicalIncoming] = await Promise.all([
    realpath(toRuntimeFsPath(versionsDir)),
    realpath(toRuntimeFsPath(incomingPath)),
  ]);
  if (isCanonicalAbsolutePathInsideRoot(physicalVersions, physicalIncoming)) return true;

  let complete = true;
  for (const directory of abandoned) {
    await removeRuntimePayloadPath(joinPathForPathShape(versionsDir, directory.name)).catch(() => { complete = false; });
  }
  return complete;
}

/**
 * Everything an install changes to make a version the running one — the versioned payload, the
 * `current`/`previous` pointers and markers, the command shims and the default-channel record —
 * while preserving the existing rollback versions. The caller holds the install root's lock and,
 * for a component with shims or the default-channel record, the home-wide activation lock.
 * Superseded versions are reclaimed before staging; `runManagedCliUpdate` retires the previous
 * rollback version only after the new version proves itself (plan R13 f).
 */
export async function activateVersionedPayload(
  params: VersionedPayloadActivationParams & Readonly<{ retainReplacedPointerDirectories?: boolean }>,
  replaceIncompleteVersion = false,
): Promise<FirstPartyPayloadPromotionResult> {
  const layout = resolveFirstPartyInstallLayout(params);
  const markers = await readInstalledVersionMarkers(layout);
  // Reclaim superseded payloads before allocating staging bytes. Without a
  // current marker a legacy install cannot identify its protected version yet.
  if (markers.currentVersionId) {
    await pruneInstalledVersions({ ...params, currentVersionId: markers.currentVersionId,
      previousVersionId: markers.previousVersionId, pendingVersionId: params.versionId });
  }
  const interruptedCopyCleanupComplete = await removeInterruptedVersionCopies(layout.versionsDir, params.payloadRoot)
    .catch(() => false);
  // Once promotion starts, finish its shims and markers as one locked operation.
  params.onProgress?.({ phase: 'installing' });
  const promotion = await promoteVersionedPayloadWithoutLock({
    componentId: params.componentId,
    versionId: params.versionId,
    stagedPayloadPath: params.payloadRoot,
    stagedPayloadAlreadyFiltered: params.payloadRootAlreadyFiltered === true,
    beforeActivate: params.beforeActivate,
    replaceIncompleteVersion,
    retainReplacedPointerDirectories: params.retainReplacedPointerDirectories,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });

  params.onProgress?.({ phase: 'finalizing' });
  const releaseChannel = await resolveDefaultReleaseChannelAfterInstall({
    componentId: params.componentId,
    installedChannel: params.channel ?? params.releaseRing ?? 'stable',
    selectAsDefault: params.selectAsDefaultReleaseChannel === true,
    processEnv: params.processEnv,
  });

  await activateInstalledShims(layout, releaseChannel, params.processEnv);
  if (!interruptedCopyCleanupComplete) warnFirstPartyRetentionAfterInstallFailed(params.onWarning);
  return promotion;
}

async function activateInstalledShims(
  layout: FirstPartyInstallLayout,
  releaseChannel: PublicReleaseRingId,
  processEnv?: NodeJS.ProcessEnv,
): Promise<void> {
  await syncInstalledFirstPartyShims({
    componentId: layout.componentId,
    channel: layout.channel,
    defaultReleaseChannelOverride: releaseChannel,
    processEnv,
  });

  if (shouldPersistDefaultManagedReleaseChannel(layout.componentId, layout.channel)) {
    await writeDefaultManagedReleaseChannel({
      releaseChannel,
      processEnv,
    });
  }
}

export async function selectInstalledCliReleaseChannel(params: Readonly<{
  releaseChannel: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
}>): Promise<void> {
  const { releaseChannel, processEnv } = params;
  if (releaseChannel === 'alpha') throw new Error('Alpha uses the independent halpha launcher.');
  const target = { componentId: 'happier-cli' as const, channel: releaseChannel, processEnv };
  const layout = resolveFirstPartyInstallLayout(target);
  await withFirstPartyPayloadMutationLock({
    layout,
    operation: async () => await withFirstPartyActivationLock({
      activationLockTarget: resolveFirstPartyActivationLockTarget(layout),
      happyHomeDir: layout.happyHomeDir,
      operation: async () => {
        const paths = resolveInstalledFirstPartyComponentPaths(target);
        if (!existsSync(paths.resolvedBinaryPath ?? paths.binaryPath)) {
          throw new Error(`Cannot set default release channel to ${getReleaseRingPublicLabel(releaseChannel)}: managed CLI install is missing`);
        }
        const snapshot = await captureShimActivationState({
          layout,
          processEnv,
          defaultReleaseChannelOverride: releaseChannel,
        });
        try {
          await activateInstalledShims(layout, releaseChannel, processEnv);
        } catch (mutationError) {
          try {
            await restoreShimActivationState(snapshot);
          } catch (restorationError) {
            throw new FirstPartyPayloadStateRestoreIncompleteError({
              mutationError,
              restorationErrors: restorationError instanceof AggregateError
                ? restorationError.errors
                : [restorationError],
            });
          }
          await discardActivationStateSnapshot(snapshot);
          throw mutationError;
        }
        await discardActivationStateSnapshot(snapshot);
      },
    }),
  });
}

/** Keep activation's current + previous and native users through the shared retention policy. */
export async function pruneInstalledVersions(params: Readonly<{
  desktopBundleId?: string;
  componentId: FirstPartyComponentId;
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
  currentVersionId: string;
  previousVersionId: string | null;
  /** An existing target must survive until promotion verifies its immutable bytes. */
  pendingVersionId?: string;
  onWarning?: (message: string) => void;
}>): Promise<void> {
  const layout = resolveFirstPartyInstallLayout(params);
  const protectedVersionIds = await Promise.all([
    readInstalledPayloadPointerVersionId(layout, layout.currentPath),
    readInstalledPayloadPointerVersionId(layout, layout.previousPath),
  ]);
  if (params.pendingVersionId) protectedVersionIds.push(params.pendingVersionId);
  const orderedVersionIdsNewestFirst = await listInstalledVersionIdsNewestFirst({
    componentId: params.componentId,
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });

  await pruneRetainedVersions({
    componentId: params.componentId,
    processEnv: params.processEnv,
    channel: params.channel,
    releaseRing: params.releaseRing,
    orderedVersionIdsNewestFirst: orderedVersionIdsNewestFirst.filter(id => !protectedVersionIds.includes(id)),
    currentVersionId: params.currentVersionId,
    previousVersionId: params.previousVersionId,
    onWarning: params.onWarning,
  });
}
