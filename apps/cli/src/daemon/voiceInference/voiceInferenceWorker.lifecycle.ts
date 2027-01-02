import { join } from 'node:path';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

import type {
  DaemonVoiceInferenceModelRuntimeState,
  DaemonVoiceInferenceModelStatus,
  DaemonVoiceInferenceNormalizationDecision,
  ModelPackManifest,
} from '@happier-dev/protocol';
import {
  DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR,
  hasDaemonVoiceInferenceInstallChanged,
  type DaemonInferenceModelInventoryUpdate,
  type DaemonVoiceInferenceInstallObservation,
} from '@happier-dev/protocol/daemon/voiceInference';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { getModelPackCatalogEntry, isPublishedModelPackCatalogEntry, listModelPackCatalogEntries } from '@happier-dev/protocol/modelPacks/catalog';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
  deriveVoiceModelPackLicenseTextDigestV1,
  deriveVoiceModelPackManifestDigestV1,
  verifyInstalledModelPackWithHost,
} from '@happier-dev/model-packs';

import { createInferenceConcurrencyCoordinator, type InferenceOperationRunner } from '@/daemon/inference/inferenceConcurrencyCoordinator';
import {
  createInferenceDiagnostics,
  createUnavailableInferenceDiagnostics,
  type InferenceDiagnostics,
} from '@/daemon/inference/inferenceDiagnostics';
import {
  createInferenceInstallBookkeeping,
  INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC,
  INFERENCE_INSTALL_PROGRESS_PERSISTENCE_INTERVAL_MS,
  type InstalledInferenceModel,
} from '@/daemon/inference/inferenceInstallBookkeeping';
import { createSharedInferenceWork } from '@/daemon/inference/sharedInferenceWork';
import { createInferenceWarmupCoordinator } from '@/daemon/inference/inferenceWarmupCoordinator';

import {
  type InstallProgress,
  fetchVoiceModelPackManifest,
  hashVoiceModelPackManifest,
  installVoiceModelPack,
  readInstalledVoiceModelPackManifest,
  removeInstalledVoiceModelPack,
  statInstalledVoiceModelPack,
} from './voiceModelPackInstaller';
import { loadDefaultVoiceInferenceRuntime } from './loadDefaultVoiceInferenceRuntime';
import {
  assertDaemonVoiceRuntimeManifestCompatible,
  isDaemonVoiceRuntimeFamilySupported,
} from './runtime/runtimeFamilyRegistry';
import { logger } from '@/ui/logger';
import type { InferenceBackgroundRemovalInput, VoiceInferenceRuntime } from './voiceInferenceRuntimeTypes';
import type { DaemonPublicVoiceModelPackEntry, DaemonPublicVoiceModelPackRuntime } from './publicModelPacks/runtime';
import { createNodeInstalledModelPackIntegrityHost, hasMissingInstalledModelFile } from './nodeModelPackIntegrityHost';
import {
  resolveVoiceInferenceIdleResidencyMs,
  resolveVoiceInferenceMaxLoadedArtifactBytes,
  resolveVoiceInferencePerModelConcurrency,
} from './voiceInferenceWorkerConfig';
import { readVoiceInferencePaths, resolveVoiceInferencePaths } from './voiceInferencePaths';
import { reconcileModelPackPromotions } from './nodeModelPackInstallerHost';
import {
  createRuntimeUnavailableError,
  createVoiceInferenceError,
  assertVoiceInferencePackIdFilesystemSafe,
  isVoiceInferenceRuntimeInvalidatingError,
  isVoiceInferenceModelKind,
  normalizePackId,
  readVoiceInferenceErrorCode,
  shouldPreserveHealthyDiagnostics,
  type RuntimeLoader,
  type VoiceInferenceModelIdentity,
  type WarmRuntimeHandle,
} from './voiceInferenceWorker.shared';

export type VoiceInferenceWorkerLifecycleHandle = Readonly<{
  stop: () => Promise<void>;
  getStatus: () => Promise<Readonly<{
    serviceState: 'unavailable' | 'idle' | 'warming' | 'ready' | 'degraded';
    normalization: DaemonVoiceInferenceNormalizationDecision;
    models: readonly DaemonVoiceInferenceModelStatus[];
  }>>;
  listModels: () => Promise<readonly DaemonVoiceInferenceModelStatus[]>;
  getModelsStatus: (...input: [packIds?: readonly string[] | null] | [packIds: null, observation: Readonly<{
    send: (update: DaemonInferenceModelInventoryUpdate) => Promise<unknown>;
    signal: AbortSignal;
  }>]) => Promise<readonly DaemonVoiceInferenceModelStatus[]>;
  waitForModelInstallChange: (
    observed: readonly DaemonVoiceInferenceInstallObservation[],
    signal?: AbortSignal,
  ) => Promise<readonly DaemonVoiceInferenceModelStatus[]>;
  resolveInstalledPack: (packId: string) => Promise<Readonly<{ localPath: string; manifest: ModelPackManifest }>>;
  reportMissingInstalledPackFile: (input: Readonly<{
    packId: string;
    manifestHash: string;
    filePath: string;
    signal?: AbortSignal;
  }>) => Promise<void>;
  runBackgroundRemoval: (input: InferenceBackgroundRemovalInput) => Promise<void>;
  installModel: (input: Readonly<{
    packId: string;
    /**
     * The requesting caller's lifetime. An install legitimately runs for
     * minutes, so the caller giving up has to reach the installer: without it
     * the download keeps running and still publishes the pack and its metadata
     * long after nobody is waiting for it.
     */
    signal?: AbortSignal | null;
    ifMissing?: boolean | 'unlessRejected';
    reportProgress?: (progress: InstallProgress) => void;
  }>) => Promise<DaemonVoiceInferenceModelStatus>;
  acceptModelPackLicense: (input: Parameters<DaemonPublicVoiceModelPackRuntime['acceptLicense']>[0]) => Promise<DaemonVoiceInferenceModelStatus>;
  removeModel: (packId: string, options?: Readonly<{ signal?: AbortSignal | null }>) => Promise<void>;
  warmModelPack: (packId: string, signal?: AbortSignal | null) => Promise<void>;
}>;

export type VoiceInferenceWorkerLifecycleContext = Readonly<{
  isStopped: () => boolean;
  getDiagnostics: () => InferenceDiagnostics;
  setDiagnostics: (diagnostics: InferenceDiagnostics) => void;
  runExclusive: <T>(packId: string, work: () => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>) => Promise<T>;
  runWithModelLease: <T>(packId: string, work: (runOperation: InferenceOperationRunner) => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>) => Promise<T>;
  runLifecycleExclusive: <T>(packId: string, work: () => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>) => Promise<T>;
  warmRuntimeForPack: (packId: string, signal?: AbortSignal | null) => Promise<WarmRuntimeHandle>;
}>;

type PublicModelPackEntry = Awaited<ReturnType<DaemonPublicVoiceModelPackRuntime['list']>>[number];
type PublicModelPackSnapshot = ReadonlyMap<string, PublicModelPackEntry>;

type VoiceInferenceWorkerLifecycleParams = Readonly<{
  runtimeLoader?: RuntimeLoader;
  visionRuntime?: VoiceInferenceRuntime;
  /**
   * Default/forked packaged runtimes require a published catalog entry and
   * consume its declared file roles. Explicit injected test runtimes own their
   * distinct fixture bytes instead; they still require a known runtime family
   * implemented by this daemon.
   */
  enforceCatalogRuntimeManifest?: boolean;
  now?: () => number;
  residencyMs?: number;
  perModelConcurrency?: number;
  maxLoadedArtifactBytes?: number;
  publicModelPacks?: DaemonPublicVoiceModelPackRuntime;
  onStop?: () => Promise<void> | void;
  retireUnusedRuntime?: (kind: ModelPackManifest['kind']) => Promise<void>;
  installerOps?: Readonly<{
    fetchManifest?: typeof fetchVoiceModelPackManifest;
    installModelPack?: typeof installVoiceModelPack;
  }>;
}>;

function sumManifestLoadedArtifactBytes(manifest: ModelPackManifest): number {
  return manifest.files.reduce((total, file) => total + Math.max(0, Math.trunc(file.sizeBytes)), 0);
}

export function createVoiceInferenceWorkerLifecycle(params?: VoiceInferenceWorkerLifecycleParams): Readonly<VoiceInferenceWorkerLifecycleHandle & VoiceInferenceWorkerLifecycleContext> {
  const paths = readVoiceInferencePaths();
  const now = params?.now ?? (() => Date.now());
  const residencyMs = params?.residencyMs ?? resolveVoiceInferenceIdleResidencyMs();
  const publicModelPacks = params?.publicModelPacks;
  const installedIntegrityHost = createNodeInstalledModelPackIntegrityHost(paths.packsRootDir);
  const installBookkeeping = createInferenceInstallBookkeeping({
    stateFilePath: paths.installsStateFilePath,
    now,
    progressPersistenceIntervalMs: INFERENCE_INSTALL_PROGRESS_PERSISTENCE_INTERVAL_MS,
    verifyInterruptedInstall: async (installed) => {
      if (!installed.version || !installed.manifestHash) return 'interrupted';
      const publicEntry = await publicModelPacks?.resolve(installed.modelId);
      if (publicEntry) {
        const manifest = publicEntry.descriptor?.loadable === true
          ? publicEntry.installedManifest
          : null;
        return manifest
          && publicEntry.installedMetadata?.manifestDigest === installed.manifestHash
          && manifest.version === installed.version
          ? 'installed'
          : 'interrupted';
      }
      const manifest = await readInstalledVoiceModelPackManifest({
        packsRootDir: paths.packsRootDir,
        packId: installed.modelId,
      });
      if (
        !manifest
        || manifest.version !== installed.version
        || hashVoiceModelPackManifest(manifest) !== installed.manifestHash
      ) {
        return 'interrupted';
      }
      await verifyInstalledModelPackWithHost({
        host: installedIntegrityHost,
        packId: installed.modelId,
        expectedManifest: manifest,
        actualManifest: manifest,
      });
      return 'installed';
    },
  });
  let recovery: Promise<void> | undefined;
  function recoverPacks(): Promise<void> {
    return recovery ??= (async () => {
      resolveVoiceInferencePaths();
      if (publicModelPacks) await publicModelPacks.ready();
      else await reconcileModelPackPromotions(paths.packsRootDir);
      await installBookkeeping.recover();
    })().catch(error => {
      recovery = undefined;
      throw error;
    });
  }
  const concurrencyCoordinator = createInferenceConcurrencyCoordinator({
    perModelConcurrency: params?.perModelConcurrency ?? resolveVoiceInferencePerModelConcurrency(),
  });
  const maxLoadedArtifactBytes = params?.maxLoadedArtifactBytes ?? resolveVoiceInferenceMaxLoadedArtifactBytes();
  // Per-pack readiness/declared-artifact bookkeeping for the daemon-side readiness snapshot (T6).
  const runtimeStateByPackId = new Map<string, DaemonVoiceInferenceModelRuntimeState>();
  const loadedArtifactBytesByPackId = new Map<string, number>();
  // In-use lease count per pack. A pack with active leases is mid-inference and must never
  // be evicted by the memory-budget LRU.
  const inUseCountByPackId = new Map<string, number>();
  const modelUseListeners = new Set<(packId: string) => void>();
  const warmupCoordinator = createInferenceWarmupCoordinator<WarmRuntimeHandle>({
    residencyMs,
    maxLoadedBytes: maxLoadedArtifactBytes,
    resolveLoadedBytes: (packId) => loadedArtifactBytesByPackId.get(packId) ?? 0,
    isInUse: (packId) => (inUseCountByPackId.get(packId) ?? 0) > 0,
    onRelease: async (packId, warmRuntime) => {
      await concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
        const currentWarmRuntime = warmRuntimeByPackId.get(packId);
        if (currentWarmRuntime === warmRuntime) {
          runtimeStateByPackId.set(packId, 'evicted');
        }
        await releaseRuntimeForPack(packId, warmRuntime);
      });
    },
  });
  const normalization: DaemonVoiceInferenceNormalizationDecision = {
    inputTransport: 'upload_transfer',
    strategy: 'daemon_decode',
    systemFfmpegAllowed: false,
  };
  const runtimeLoader = params?.runtimeLoader ?? loadDefaultVoiceInferenceRuntime;
  const enforceCatalogRuntimeManifest = params?.enforceCatalogRuntimeManifest !== false;
  const fetchManifest = params?.installerOps?.fetchManifest ?? fetchVoiceModelPackManifest;
  const installModelPack = params?.installerOps?.installModelPack ?? installVoiceModelPack;

  function isCatalogRuntimeAdmitted(
    entry: ReturnType<typeof getModelPackCatalogEntry>,
  ): boolean {
    return Boolean(
      entry
      && isDaemonVoiceRuntimeFamilySupported(entry.runtimeFamily)
      && (!enforceCatalogRuntimeManifest || isPublishedModelPackCatalogEntry(entry)),
    );
  }

  let diagnostics: InferenceDiagnostics = createUnavailableInferenceDiagnostics();
  let stopPromise: Promise<void> | undefined;
  const warmRuntimeByPackId = new Map<string, WarmRuntimeHandle>();
  // Attempt-local currentness latch for public runtimes. The plugin reload
  // controller remains the event owner; this map only identifies which exact
  // warm resources that event must retire.
  const warmPublicPluginIdByPackId = new Map<string, string>();
  const stopScopedController = new AbortController();
  const activeInstallPackIds = new Set<string>();
  const sharedInstalls = createSharedInferenceWork<DaemonVoiceInferenceModelStatus, InstallProgress>();
  let publicInvalidationTail = Promise.resolve();
  let unsubscribePublicInvalidations: (() => void) | null = null;
  let publicInvalidationEpoch = 0;

  function throwIfWarmAborted(signal: AbortSignal | null | undefined): void {
    if (signal?.aborted) {
      throw createVoiceInferenceError('cancelled');
    }
  }

  async function loadRuntime(): Promise<VoiceInferenceRuntime> {
    try {
      const runtime = await runtimeLoader();
      if (!runtime) {
        diagnostics = createUnavailableInferenceDiagnostics();
        throw createVoiceInferenceError('runtime_unavailable');
      }
      diagnostics = createInferenceDiagnostics({ runtimeState: 'ready' });
      return runtime;
    } catch (error) {
      diagnostics = createUnavailableInferenceDiagnostics();
      throw createRuntimeUnavailableError(error);
    }
  }

  async function releaseRuntimeForPack(
    packId: string,
    expectedWarmRuntime?: WarmRuntimeHandle,
  ): Promise<void> {
    const currentWarmRuntime = warmRuntimeByPackId.get(packId);
    const warmRuntime = expectedWarmRuntime ?? currentWarmRuntime;
    if (!warmRuntime) {
      loadedArtifactBytesByPackId.delete(packId);
      return;
    }
    if (currentWarmRuntime === warmRuntime) {
      loadedArtifactBytesByPackId.delete(packId);
    }
    try {
      await warmRuntime.runtime.releaseModel?.({
        packId,
        packDir: warmRuntime.packDir,
        manifest: warmRuntime.manifest,
        runtimeDescriptor: warmRuntime.runtimeDescriptor,
        supportArtifacts: warmRuntime.supportArtifacts,
      });
    } finally {
      if (warmRuntimeByPackId.get(packId) === warmRuntime) {
        warmRuntimeByPackId.delete(packId);
        const kind = warmRuntime.manifest.kind;
        // A child is shared by all packs of its kind. Keep it until the last
        // model release finishes, including any peer warm already admitted.
        if (params?.retireUnusedRuntime &&
          ![...warmRuntimeByPackId.values()].some(peer => peer.manifest.kind === kind)) {
          await params.retireUnusedRuntime(kind);
        }
      }
    }
  }

  async function clearWarmRuntimeForPack(packId: string): Promise<void> {
    await warmupCoordinator.release(packId, { skipOnRelease: true });
    runtimeStateByPackId.delete(packId);
    warmPublicPluginIdByPackId.delete(packId);
    await releaseRuntimeForPack(packId);
  }

  function resolveRuntimeStateForPack(packId: string): DaemonVoiceInferenceModelRuntimeState {
    return runtimeStateByPackId.get(packId) ?? 'cold';
  }

  async function readPublicModelPackSnapshot(packIds?: readonly string[], scope?: 'voice', mode: 'detail' | 'inventory' = 'detail'): Promise<PublicModelPackSnapshot> {
    const publicKeys = packIds?.filter(packId => !getModelPackCatalogEntry(packId));
    if (!publicModelPacks || publicKeys?.length === 0) return new Map();
    const entries = await publicModelPacks.list(publicKeys, scope, mode);
    return new Map(entries.map((entry) => [entry.key, entry]));
  }

  type ModelStatusSnapshot = Readonly<{
    installEntriesByPackId: ReadonlyMap<string, InstalledInferenceModel>;
    statByPackId: ReadonlyMap<string, Awaited<ReturnType<typeof statInstalledVoiceModelPack>>>;
  }>;

  function resolveModelIdentity(
    packId: string,
    manifest: VoiceInferenceModelIdentity | null,
    publicSnapshot: PublicModelPackSnapshot,
    installed: InstalledInferenceModel | null,
  ): VoiceInferenceModelIdentity | null {
    if (manifest) {
      return {
        kind: manifest.kind,
        model: manifest.model,
      };
    }

    const publicEntry = publicSnapshot.get(packId);
    if (publicEntry?.descriptor?.contribution) {
      return {
        kind: publicEntry.descriptor.contribution.manifest.kind,
        model: publicEntry.descriptor.contribution.manifest.model,
      };
    }

    const catalogEntry = getModelPackCatalogEntry(packId);
    if (catalogEntry) {
      return {
        kind: catalogEntry.kind,
        model: catalogEntry.model,
      };
    }

    if (installed && isVoiceInferenceModelKind(installed.kind) && typeof installed.model === 'string' && installed.model.trim().length > 0) {
      return {
        kind: installed.kind,
        model: installed.model,
      };
    }

    return null;
  }

  async function buildModelStatus(
    packId: string,
    publicSnapshot: PublicModelPackSnapshot,
    snapshot?: ModelStatusSnapshot,
    mode: 'detail' | 'inventory' = 'detail',
  ): Promise<DaemonVoiceInferenceModelStatus> {
    const publicEntry = publicSnapshot.get(packId) ?? null;
    const catalogEntry = getModelPackCatalogEntry(packId);
    const installed = snapshot ? snapshot.installEntriesByPackId.get(packId) ?? null : await installBookkeeping.status(packId);
    // A public inventory row describes installation or cleanup. Exact status
    // and execution can still open the installed manifest for runtime facts.
    const storedSpeechIdentity = installed && isVoiceInferenceModelKind(installed.kind)
      && installed.kind !== 'transformers_onnx' && typeof installed.model === 'string' && installed.model.trim().length > 0;
    const shallow = mode === 'inventory' && Boolean(catalogEntry || publicEntry || storedSpeechIdentity);
    const publicManifest = publicEntry?.installedManifest ?? (publicEntry && !shallow
      && !publicEntry.descriptor && !publicEntry.installedMetadata
      ? await readInstalledVoiceModelPackManifest({ packsRootDir: paths.packsRootDir, packId: publicEntry.directoryKey }) : null);
    const statResult = publicEntry
      ? {
          exists: Boolean(shallow ? (!publicEntry.descriptor || publicEntry.installedMetadata || storedSpeechIdentity) &&
            (await statInstalledVoiceModelPack({ packsRootDir: paths.packsRootDir, packId: publicEntry.directoryKey })).exists
            : publicManifest),
          updatedAtMs: publicEntry.installedMetadata?.verifiedAtMs ?? null,
        }
      : snapshot?.statByPackId.get(packId) ?? await statInstalledVoiceModelPack({ packsRootDir: paths.packsRootDir, packId });
    const manifest = publicEntry ? publicManifest
      : statResult.exists && !shallow ? await readInstalledVoiceModelPackManifest({ packsRootDir: paths.packsRootDir, packId }) : null;
    const identity = resolveModelIdentity(packId, manifest, publicSnapshot, installed);
    const task = publicEntry?.descriptor?.contribution?.task ?? manifest?.task ?? catalogEntry?.task;
    const model = identity?.model ?? (shallow ? publicEntry?.identity.packId : undefined);
    if (!model) {
      throw createVoiceInferenceError('internal_error', 'voice_inference_model_identity_missing');
    }
    const kind = shallow && publicEntry && !task && identity?.kind === 'transformers_onnx' ? null : identity?.kind ?? null;
    // A retained pack.json is also a recovery/discard locator. A recorded
    // integrity refusal remains authoritative after restart.
    const reconciledArtifactRejected = installed?.artifactRejected === true;
    // New installs await recovery before writing progress. Before recovery starts,
    // a persisted installing record is a stopped predecessor's checkpoint.
    const orphanedInstall = !recovery && installed?.state === 'installing';
    // Retained bytes are not a current install when the catalog admits a
    // replacement but cannot load the installed artifact.
    const descriptor = publicEntry?.descriptor;
    const needsCurrentPluginInstall = descriptor?.installable === true && !descriptor.loadable;
    const installedArtifactExists = statResult.exists && !reconciledArtifactRejected
      && !orphanedInstall && !needsCurrentPluginInstall;
    const declaredVoices = publicEntry?.descriptor?.contribution?.manifest.voices
      ?? manifest?.voices
      ?? [];
    const declaredDefaultVoiceId = publicEntry?.descriptor?.contribution?.manifest.defaultVoiceId
      ?? manifest?.defaultVoiceId
      ?? declaredVoices[0]?.id
      ?? null;
    let runtimeSupported = publicEntry?.descriptor?.contribution
      ? isDaemonVoiceRuntimeFamilySupported(publicEntry.descriptor.contribution.manifest.runtime.family)
        && publicEntry.descriptor.status === 'available'
      : catalogEntry
        ? isCatalogRuntimeAdmitted(catalogEntry)
        : false;
    if (!shallow && !publicEntry && runtimeSupported && enforceCatalogRuntimeManifest && installedArtifactExists) {
      if (!manifest) {
        runtimeSupported = false;
      } else {
        try {
          assertDaemonVoiceRuntimeManifestCompatible(packId, manifest);
        } catch {
          runtimeSupported = false;
        }
      }
    }
    return {
      packId,
      pluginIdentity: publicEntry?.identity ?? null,
      kind,
      ...(task ? { task } : {}),
      model,
      version: installed?.version ?? manifest?.version ?? publicEntry?.installedMetadata?.packVersion
        ?? publicEntry?.descriptor?.contribution?.manifest.version ?? null,
      executionSupport: ['daemon'],
      runtimeFamily: publicEntry?.runtimeDescriptor?.family ?? catalogEntry?.runtimeFamily ?? null,
      runtimeSupported,
      installState: orphanedInstall ? 'error'
        : installed?.state === 'installing' ? 'installing'
        : installedArtifactExists ? 'installed'
        : installed?.state === 'error' ? 'error' : 'not_installed',
      progress: !orphanedInstall && installed?.progress
        ? {
            phase: installed.progress.phase,
            progress: installed.progress.progress,
            bytesDownloaded: installed.progress.bytesDownloaded ?? null,
            totalBytes: installed.progress.totalBytes ?? null,
            message: installed.progress.message ?? null,
          }
        : null,
      lastError: orphanedInstall ? INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC : installed?.lastError ?? null,
      updatedAtMs: Math.trunc(reconciledArtifactRejected || orphanedInstall
        ? installed!.updatedAtMs
        : statResult.updatedAtMs ?? installed?.updatedAtMs ?? 0),
      // Additive readiness snapshot fields (T6). The declared artifact byte count is only
      // meaningful while that pack's runtime is loaded; it is not process-memory telemetry.
      runtimeState: resolveRuntimeStateForPack(packId),
      inUse: (inUseCountByPackId.get(packId) ?? 0) > 0,
      ...(loadedArtifactBytesByPackId.has(packId)
        ? { loadedArtifactBytes: loadedArtifactBytesByPackId.get(packId) ?? 0 }
        : {}),
      ...(publicEntry?.descriptor?.contribution?.manifest.license.requiresAcceptance
        && publicEntry.descriptor.contribution.manifest.license.text
        && publicEntry.descriptor.identity
        ? {
            licenseReview: {
              pluginId: publicEntry.descriptor.identity.pluginId,
              packId: publicEntry.descriptor.identity.packId,
              pluginVersion: publicEntry.descriptor.pluginVersion,
              packVersion: publicEntry.descriptor.contribution.manifest.version,
              licenseId: publicEntry.descriptor.contribution.manifest.license.id,
              licenseTitle: publicEntry.descriptor.contribution.manifest.license.title,
              licenseText: publicEntry.descriptor.contribution.manifest.license.text,
              licenseSourceUrl: publicEntry.descriptor.contribution.manifest.license.url,
              licenseTextDigest: deriveVoiceModelPackLicenseTextDigestV1(
                publicEntry.descriptor.contribution.manifest.license.text,
              ),
              artifactBinding: publicEntry.descriptor.artifactBinding,
              accepted: publicEntry.descriptor.status !== 'blocked'
                || publicEntry.descriptor.reason !== 'license_acceptance_required',
            },
          }
        : { licenseReview: null }),
      ...(kind === 'tts_sherpa'
        ? {
            voices: declaredVoices,
            defaultVoiceId: declaredDefaultVoiceId,
          }
        : {}),
    };
  }

  async function listKnownPackIds(publicSnapshot: PublicModelPackSnapshot, scope?: 'voice') {
    const installEntriesByPackId = new Map((await installBookkeeping.list())
      .filter(entry => scope !== 'voice' || (getModelPackCatalogEntry(entry.modelId)?.kind ?? entry.kind) !== 'transformers_onnx')
      .map(entry => [entry.modelId, entry]));
    const catalogEntries = listModelPackCatalogEntries().filter(entry => scope !== 'voice' || entry.kind !== 'transformers_onnx');
    const statByPackId = new Map(await Promise.all(catalogEntries.map(async entry => [
      entry.packId,
      await statInstalledVoiceModelPack({ packsRootDir: paths.packsRootDir, packId: entry.packId }),
    ] as const)));
    const packIds = [...new Set([
      ...installEntriesByPackId.keys(),
      ...publicSnapshot.keys(),
      ...catalogEntries.filter(entry => entry.kind === 'transformers_onnx').map(entry => entry.packId),
      ...[...statByPackId].filter(([, stat]) => stat.exists).map(([packId]) => packId),
    ])];
    return { packIds, installEntriesByPackId, statByPackId };
  }

  async function readRuntimePackSource(packId: string) {
    const epoch = publicInvalidationEpoch;
    const catalogEntry = getModelPackCatalogEntry(packId);
    const publicEntry = catalogEntry ? null : await publicModelPacks?.resolve(packId);
    return { epoch, catalogEntry, publicEntry, task: catalogEntry?.task ?? publicEntry?.descriptor?.contribution?.task };
  }

  type RuntimePackSource = Awaited<ReturnType<typeof readRuntimePackSource>>;

  function claimRuntimePackSource(packId: string, { publicEntry, epoch }: RuntimePackSource): void {
    if (!publicEntry) {
      warmPublicPluginIdByPackId.delete(packId);
      return;
    }
    if (epoch !== publicInvalidationEpoch) {
      throw createVoiceInferenceError('runtime_unavailable', 'voice_inference_public_pack_generation_stale');
    }
    // A reload during native warm retires this runtime under the existing lifecycle lock.
    warmPublicPluginIdByPackId.set(packId, publicEntry.identity.pluginId);
  }

  async function resolvePackManifest(packId: string, publicEntry: DaemonPublicVoiceModelPackEntry | null | undefined): Promise<Readonly<{
    packDir: string;
    manifest: ModelPackManifest;
    runtimeDescriptor: WarmRuntimeHandle['runtimeDescriptor'];
    supportArtifacts: WarmRuntimeHandle['supportArtifacts'];
  }>> {
    if ((await installBookkeeping.status(packId)).artifactRejected) {
      throw createVoiceInferenceError('model_not_installed');
    }
    if (publicEntry) {
      if (publicEntry.descriptor?.status === 'blocked' && publicEntry.descriptor.reason === 'license_acceptance_required') {
        throw createVoiceInferenceError('local_inference_license_required');
      }
      if (
        !publicEntry.installedManifest
        || !publicEntry.runtimeDescriptor
        || publicEntry.descriptor?.loadable !== true
      ) {
        throw createVoiceInferenceError('model_not_installed');
      }
      return {
        packDir: join(paths.packsRootDir, publicEntry.directoryKey),
        manifest: publicEntry.installedManifest,
        runtimeDescriptor: publicEntry.runtimeDescriptor,
        supportArtifacts: publicEntry.supportArtifacts,
      };
    }
    const safePackId = assertVoiceInferencePackIdFilesystemSafe(packId);
    const manifest = await readInstalledVoiceModelPackManifest({ packsRootDir: paths.packsRootDir, packId: safePackId });
    if (!manifest) {
      throw createVoiceInferenceError('model_not_installed');
    }
    if (enforceCatalogRuntimeManifest) {
      assertDaemonVoiceRuntimeManifestCompatible(safePackId, manifest);
    }
    return {
      packDir: join(paths.packsRootDir, safePackId),
      manifest,
      runtimeDescriptor: null,
      supportArtifacts: Object.freeze([]),
    };
  }

  async function rejectMissingInstalledPack(packId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await installBookkeeping.rejectArtifact(packId).catch((writeError: unknown) => {
      logger.warnLocalFile('inference_install_rejection_write_failed', writeError instanceof Error ? writeError.name : 'unknown');
    });
  }

  async function warmInstalledPack(
    runtime: VoiceInferenceRuntime,
    packId: string,
    pack: Omit<WarmRuntimeHandle, 'runtime'>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await runtime.warmModel?.({ packId, ...pack, signal });
    } catch (error) {
      if (signal.aborted || isVoiceInferenceRuntimeInvalidatingError(error)) throw error;
      if (!await hasMissingInstalledModelFile(pack.packDir, pack.manifest)) throw error;
      throwIfWarmAborted(signal);
      await rejectMissingInstalledPack(packId, signal);
      throw createVoiceInferenceError('model_not_installed');
    }
  }

  async function warmRuntimeForPack(
    packId: string,
    signal?: AbortSignal | null,
    backgroundWarmup?: Readonly<{ source: RuntimePackSource | undefined }>,
  ): Promise<WarmRuntimeHandle> {
    const warmSignal = signal
      ? AbortSignal.any([stopScopedController.signal, signal])
      : stopScopedController.signal;
    throwIfWarmAborted(warmSignal);
    try {
      await raceWithAbort(recoverPacks(), warmSignal);
      const warmRuntime = await warmupCoordinator.warm(packId, (loadSignal) => loadWarmRuntime(
        packId,
        loadSignal,
        backgroundWarmup,
      ), warmSignal);
      diagnostics = { ...diagnostics, runtimeState: 'ready' };
      return warmRuntime;
    } catch (error) {
      if (warmSignal.aborted && !readVoiceInferenceErrorCode(error)) {
        throwIfWarmAborted(warmSignal);
      }
      throw error;
    }
  }

  async function loadWarmRuntime(
    packId: string,
    warmSignal: AbortSignal,
    backgroundWarmup: Readonly<{ source: RuntimePackSource | undefined }> | undefined,
  ): Promise<WarmRuntimeHandle> {
    try {
      const admittedSource = backgroundWarmup?.source ?? await readRuntimePackSource(packId);
      const { publicEntry, catalogEntry } = admittedSource;
      throwIfWarmAborted(warmSignal);
      claimRuntimePackSource(packId, admittedSource);
      if (!publicEntry && !isCatalogRuntimeAdmitted(catalogEntry)) {
        throw createVoiceInferenceError('unsupported_runtime_family');
      }
      const runtimeFamily = publicEntry?.runtimeDescriptor?.family ?? catalogEntry?.runtimeFamily;
      if (!runtimeFamily || runtimeFamily === 'transformers_onnx' || !isDaemonVoiceRuntimeFamilySupported(runtimeFamily)) {
        throw createVoiceInferenceError('unsupported_runtime_family');
      }
      const { packDir, manifest, runtimeDescriptor, supportArtifacts } = await resolvePackManifest(packId, publicEntry);
      throwIfWarmAborted(warmSignal);
      diagnostics = { ...diagnostics, runtimeState: 'warming' };
      runtimeStateByPackId.set(packId, 'warming');
      const loadedRuntime = await loadRuntime();
      const handle = { runtime: loadedRuntime, packDir, manifest, runtimeDescriptor, supportArtifacts };
      // Claim the runtime before native warm can yield to a peer pack's eviction.
      warmRuntimeByPackId.set(packId, handle);
      try {
        throwIfWarmAborted(warmSignal);
        await warmInstalledPack(loadedRuntime, packId, handle, warmSignal);
        // A native call can return a late ordinary success after its cancellation signal. Do not
        // publish that stale runtime; cancellation owns the terminal fact and cleanup below.
        throwIfWarmAborted(warmSignal);
        if (backgroundWarmup) {
          // Reserve dummy inference for explicit warm-up. Ordinary prime failures
          // leave the loaded model usable, while cancellation still retires it.
          try {
            await loadedRuntime.primeModel?.({ packId, packDir, manifest, runtimeDescriptor, supportArtifacts, signal: warmSignal });
          } catch (error) {
            if (warmSignal.aborted || isVoiceInferenceRuntimeInvalidatingError(error)) {
              throw error;
            }
          }
          throwIfWarmAborted(warmSignal);
        }
        if (publicEntry && loadedRuntime.warmModel) {
          await publicModelPacks!.recordLoaded(packId);
          throwIfWarmAborted(warmSignal);
        }
      } catch (error) {
        try {
          await releaseRuntimeForPack(packId, handle);
        } catch {
          // Preserve the originating warm/prime failure; release is best-effort cleanup.
        }
        throw error;
      }
      loadedArtifactBytesByPackId.set(packId, sumManifestLoadedArtifactBytes(manifest));
      runtimeStateByPackId.set(packId, 'ready');
      return handle;
    } catch (error) {
      loadedArtifactBytesByPackId.delete(packId);
      runtimeStateByPackId.delete(packId);
      warmPublicPluginIdByPackId.delete(packId);
      if (readVoiceInferenceErrorCode(error) === 'runtime_unavailable') {
        diagnostics = createUnavailableInferenceDiagnostics();
      } else {
        const preserveHealthyDiagnostics = warmSignal.aborted || shouldPreserveHealthyDiagnostics(error);
        diagnostics = createInferenceDiagnostics({
          runtimeState: preserveHealthyDiagnostics ? 'ready' : 'degraded',
          lastError: preserveHealthyDiagnostics
            ? null
            : error instanceof Error
              ? error.message
              : String(error ?? ''),
        });
      }
      throw error;
    }
  }

  unsubscribePublicInvalidations = publicModelPacks?.subscribeInvalidations?.((changedPluginIds) => {
    if (changedPluginIds.length === 0) return;
    publicInvalidationEpoch += 1;
    const changed = new Set(changedPluginIds);
    const retiredPackIds = [...warmPublicPluginIdByPackId.entries()]
      .filter(([, pluginId]) => changed.has(pluginId))
      .map(([packId]) => packId);
    if (retiredPackIds.length === 0) return;
    const retirements = retiredPackIds.map(packId => concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
      // A reload/update/disable ends the admitted runtime epoch. Future inference
      // re-resolves and verifies the current plugin generation before warming.
      await clearWarmRuntimeForPack(packId);
    }).catch((error) => {
      diagnostics = createInferenceDiagnostics({
        runtimeState: 'degraded',
        lastError: error instanceof Error ? error.message : 'voice_inference_public_runtime_release_failed',
      });
    }));
    publicInvalidationTail = Promise.all([publicInvalidationTail, ...retirements]).then(() => undefined);
  }) ?? null;

  async function withModelUse<T>(packId: string, work: () => Promise<T>): Promise<T> {
    // Both queued compute and open streams retain the model against LRU eviction.
    const count = inUseCountByPackId.get(packId) ?? 0;
    inUseCountByPackId.set(packId, count + 1);
    if (count === 0) for (const listener of modelUseListeners) listener(packId);
    try {
      return await work();
    } finally {
      const next = (inUseCountByPackId.get(packId) ?? 1) - 1;
      if (next > 0) inUseCountByPackId.set(packId, next);
      else {
        inUseCountByPackId.delete(packId);
        for (const listener of modelUseListeners) listener(packId);
      }
    }
  }

  function runStopScopedInstall(
    packId: string,
    signal: AbortSignal,
    install: () => Promise<DaemonVoiceInferenceModelStatus>,
  ): Promise<DaemonVoiceInferenceModelStatus> {
    return concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
      activeInstallPackIds.add(packId);
      try {
        return await install();
      } finally {
        activeInstallPackIds.delete(packId);
      }
    }, { signal });
  }

  async function getModelsStatus(packIds?: readonly string[] | null, projection?: 'inventory') {
    const requestedPackIds = packIds && packIds.length > 0 ? [...new Set(packIds)] : undefined;
    const mode = projection ?? (requestedPackIds ? 'detail' : 'inventory');
    const publicSnapshot = await readPublicModelPackSnapshot(requestedPackIds, undefined, mode);
    const snapshot = requestedPackIds ? undefined : await listKnownPackIds(publicSnapshot);
    // An unscoped read is the Local models screen's one batched observation:
    // every published catalog pack answers, installed or not, beside discovered packs.
    const targetPackIds = requestedPackIds ?? [...new Set([
      ...snapshot!.packIds,
      ...listModelPackCatalogEntries().filter(isPublishedModelPackCatalogEntry).map(entry => entry.packId),
    ])];
    const currentPackIds = mode === 'inventory'
      ? targetPackIds.filter(packId => !parseQualifiedPluginContributionKey(packId) || publicSnapshot.has(packId))
      : targetPackIds;
    return await Promise.all(currentPackIds.map(packId => buildModelStatus(packId, publicSnapshot, snapshot, mode)));
  }

  async function observeModelChanges(
    observed: readonly DaemonVoiceInferenceInstallObservation[] | null,
    send: (update: DaemonInferenceModelInventoryUpdate) => Promise<unknown>,
    callerSignal?: AbortSignal,
  ): Promise<readonly DaemonVoiceInferenceModelStatus[]> {
    const signal = callerSignal
      ? AbortSignal.any([stopScopedController.signal, callerSignal]) : stopScopedController.signal;
    const baseline = observed && new Map(observed.map(model => [model.packId, model]));
    const published = new Map<string, DaemonVoiceInferenceModelStatus>();
    const dirty = new Set(baseline?.keys());
    let changed = Promise.withResolvers<void>();
    const onAbort = () => changed.resolve();
    const onChange = (packId?: string) => {
      if (!packId || (baseline && !baseline.has(packId))) return;
      dirty.add(packId);
      changed.resolve();
    };
    const unobserve = installBookkeeping.subscribeToModelChanges(onChange);
    const unobservePublic = publicModelPacks?.subscribeChanges(onChange);
    if (!baseline) modelUseListeners.add(onChange);
    signal.addEventListener('abort', onAbort, { once: true });
    const checkLifetime = () => {
      if (signal.aborted) throw createVoiceInferenceError('cancelled', 'voice_inference_cancelled');
    };
    try {
      checkLifetime();
      if (!baseline) {
        // Subscribe before reading so first-use changes and concurrent imports
        // reach this stream after the initial shallow inventory.
        const models = await getModelsStatus(null, 'inventory');
        checkLifetime();
        for (const model of models) published.set(model.packId, model);
        await send({ kind: 'snapshot', models });
      }
      while (!signal.aborted) {
        if (dirty.size === 0) await changed.promise;
        checkLifetime();
        const packIds = [...dirty];
        dirty.clear();
        changed = Promise.withResolvers<void>();
        const models = await getModelsStatus(packIds, 'inventory');
        checkLifetime();
        const currentPackIds = new Set(models.map(model => model.packId));
        if (baseline) {
          if (packIds.some(packId => !currentPackIds.has(packId))) {
            throw createVoiceInferenceError('model_not_installed');
          }
          const updates = models.filter(model => {
            const previous = baseline.get(model.packId);
            return previous && hasDaemonVoiceInferenceInstallChanged(previous, model);
          });
          if (updates.length > 0) return updates;
        } else {
          if (packIds.some(packId => published.has(packId) && !currentPackIds.has(packId))) {
            const inventory = await getModelsStatus(null, 'inventory');
            checkLifetime();
            published.clear();
            for (const model of inventory) published.set(model.packId, model);
            await send({ kind: 'snapshot', models: inventory });
            continue;
          }
          const updates = models.filter(model => !sameStrictJsonValue(published.get(model.packId) ?? null, model,
            { omitUndefinedObjectMembers: true }));
          if (updates.length === 0) continue;
          for (const model of updates) published.set(model.packId, model);
          await send({ kind: 'change', models: updates });
        }
      }
      throw createVoiceInferenceError('cancelled', 'voice_inference_cancelled');
    } finally {
      signal.removeEventListener('abort', onAbort);
      unobserve();
      unobservePublic?.();
      modelUseListeners.delete(onChange);
    }
  }

  // One lease on the singleton Vision slot per admitted pack. Callers queued
  // for the same pack share that lease until their own lifetimes settle.
  const visionLeases = new Map<string, ReturnType<typeof beginVisionLease>>();

  async function releaseVisionPack(packId: string): Promise<void> {
    await clearWarmRuntimeForPack(packId).catch((error: unknown) => {
      logger.warnLocalFile('inference_model_release_failed', error instanceof Error ? error.name : 'unknown');
    });
  }

  function beginVisionLease(packId: string) {
    const ready = Promise.withResolvers<void>();
    const end = Promise.withResolvers<void>();
    const admission = new AbortController();
    const done = concurrencyCoordinator.runLifecycleExclusive('vision:background-removal', async () => {
      ready.resolve();
      await end.promise;
      await concurrencyCoordinator.runLifecycleExclusive(packId, () => releaseVisionPack(packId));
    }, { signal: admission.signal }).catch(ready.reject);

    return { ready: ready.promise, async finish() {
      end.resolve();
      // A caller can withdraw while its pack is still waiting for the slot.
      admission.abort();
      await done;
    } };
  }

  async function withVisionPack<T>(
    packId: string,
    callerSignal: AbortSignal,
    use: (signal: AbortSignal) => Promise<T>,
    explicitWarmSource?: RuntimePackSource,
  ): Promise<T> {
    const runtime = params?.visionRuntime;
    const warmModel = runtime?.warmModel;
    if (!runtime || !warmModel) throw createVoiceInferenceError('runtime_unavailable');
    const signal = AbortSignal.any([stopScopedController.signal, callerSignal]);
    throwIfWarmAborted(signal);
    await raceWithAbort(recoverPacks(), signal);
    const lease = visionLeases.get(packId) ?? beginVisionLease(packId);
    visionLeases.set(packId, lease);
    try {
      return await withModelUse(packId, async () => {
        await raceWithAbort(lease.ready, signal);
        return await concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
          try {
            if (!warmRuntimeByPackId.has(packId)) {
              const source = explicitWarmSource ?? await readRuntimePackSource(packId);
              if (source.task !== 'background-removal') {
                throw createVoiceInferenceError('unsupported_runtime_family');
              }
              const pack = await resolvePackManifest(packId, source.publicEntry);
              throwIfWarmAborted(signal);
              claimRuntimePackSource(packId, source);
              warmRuntimeByPackId.set(packId, { ...pack, runtime });
              runtimeStateByPackId.set(packId, 'warming');
              await warmInstalledPack(runtime, packId, pack, signal);
              throwIfWarmAborted(signal);
              loadedArtifactBytesByPackId.set(packId, sumManifestLoadedArtifactBytes(pack.manifest));
              runtimeStateByPackId.set(packId, 'ready');
            }
            return await use(signal);
          } catch (error) {
            // Cancellation or broken IPC can terminate native state. A peer
            // queued for this pack then opens a fresh child in this same slot.
            if (signal.aborted || runtimeStateByPackId.get(packId) === 'warming'
              || isVoiceInferenceRuntimeInvalidatingError(error)) await releaseVisionPack(packId);
            throw error;
          }
        }, { signal });
      });
    } finally {
      if (!inUseCountByPackId.has(packId) && visionLeases.get(packId) === lease) {
        visionLeases.delete(packId);
        await lease.finish();
      }
    }
  }

  return {
    isStopped: () => stopPromise !== undefined,
    getDiagnostics: () => diagnostics,
    setDiagnostics: (next) => {
      diagnostics = next;
    },
    runExclusive: async <T>(packId: string, work: () => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>): Promise<T> => await withModelUse(packId, () => concurrencyCoordinator.runExclusive(packId, work, options)),
    runWithModelLease: async <T>(packId: string, work: (runOperation: InferenceOperationRunner) => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>): Promise<T> => await withModelUse(packId, () => concurrencyCoordinator.runWithModelLease(packId, work, options)),
    runLifecycleExclusive: async <T>(packId: string, work: () => Promise<T>, options?: Readonly<{ signal?: AbortSignal | null }>): Promise<T> => await concurrencyCoordinator.runLifecycleExclusive(packId, work, options),
    warmRuntimeForPack,
    stop: () => stopPromise ??= Promise.resolve().then(async () => {
      stopScopedController.abort();
      unsubscribePublicInvalidations?.();
      unsubscribePublicInvalidations = null;
      await publicInvalidationTail;
      await params?.onStop?.();
      // Join active installs and retire runtimes, including packs retained by queued model use.
      const packIds = new Set([...warmRuntimeByPackId.keys(), ...inUseCountByPackId.keys(), ...activeInstallPackIds]);
      for (const packId of packIds) {
        await concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
          await clearWarmRuntimeForPack(packId);
        });
      }
    }),
    getStatus: async () => {
      const publicSnapshot = await readPublicModelPackSnapshot(undefined, 'voice');
      const snapshot = await listKnownPackIds(publicSnapshot, 'voice');
      const { packIds } = snapshot;
      return {
        serviceState:
          diagnostics.runtimeState === 'ready' && packIds.length === 0
            ? 'idle'
            : diagnostics.runtimeState === 'downloading'
              ? 'warming'
              : diagnostics.runtimeState === 'error'
                ? 'degraded'
                : diagnostics.runtimeState,
        normalization,
        models: (await Promise.all(packIds.map(async (packId) => await buildModelStatus(packId, publicSnapshot, snapshot))))
          .filter(model => model.kind !== 'transformers_onnx'),
      };
    },
    listModels: async () => {
      const publicSnapshot = await readPublicModelPackSnapshot();
      const snapshot = await listKnownPackIds(publicSnapshot);
      return await Promise.all(snapshot.packIds.map(async (packId) => await buildModelStatus(packId, publicSnapshot, snapshot)));
    },
    getModelsStatus: (...[packIds, observation]) => observation
      ? observeModelChanges(null, observation.send, observation.signal)
      : getModelsStatus(packIds),
    waitForModelInstallChange: async (observed, signal) => await observeModelChanges(observed, async () => {}, signal),
    resolveInstalledPack: async (packId) => {
      await recoverPacks();
      const publicEntry = getModelPackCatalogEntry(packId) ? null : await publicModelPacks?.resolve(packId);
      const { packDir, manifest } = await resolvePackManifest(packId, publicEntry);
      return { localPath: packDir, manifest };
    },
    reportMissingInstalledPackFile: async ({ packId, manifestHash, filePath, signal }) => {
      signal?.throwIfAborted();
      await recoverPacks();
      await concurrencyCoordinator.runLifecycleExclusive(packId, async () => {
        const publicEntry = getModelPackCatalogEntry(packId) ? null : await publicModelPacks?.resolve(packId);
        const installed = await resolvePackManifest(packId, publicEntry).catch((error: unknown) => {
          if (readVoiceInferenceErrorCode(error) === 'model_not_installed') return null;
          throw error;
        });
        if (!installed || hashVoiceModelPackManifest(installed.manifest) !== manifestHash) return;
        // The reporting child may have raced a reinstall of the same manifest.
        if (await hasMissingInstalledModelFile(installed.packDir, installed.manifest, filePath)) {
          await rejectMissingInstalledPack(packId, signal);
        }
      }, { signal });
    },
    runBackgroundRemoval: async (input) => {
      const run = params?.visionRuntime?.runBackgroundRemoval;
      if (!run) throw createVoiceInferenceError('runtime_unavailable');
      await withVisionPack(input.packId, input.signal, (signal) => run({ ...input, signal }));
    },
    installModel: async ({ packId, signal: callerSignal, ifMissing, reportProgress: notifyProgress }) => {
      // Daemon shutdown and caller abandonment both cancel this install.
      const installSignal = callerSignal
        ? AbortSignal.any([stopScopedController.signal, callerSignal])
        : stopScopedController.signal;
      const normalizedPackId = normalizePackId(packId);
      if (!normalizedPackId) {
        throw createVoiceInferenceError('internal_error', 'voice_inference_pack_missing');
      }
      await raceWithAbort(recoverPacks(), installSignal);
      const publicEntry = await publicModelPacks?.resolve(normalizedPackId);

      async function installedForDemand(packId: string, snapshot: PublicModelPackSnapshot): Promise<DaemonVoiceInferenceModelStatus | null> {
        if (!ifMissing) return null;
        const current = await buildModelStatus(packId, snapshot);
        if (current.installState === 'installed' && current.runtimeSupported) return current;
        if (ifMissing === 'unlessRejected' && current.installState === 'error'
          && (await installBookkeeping.status(packId)).artifactRejected) {
          throw createVoiceInferenceError(DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR);
        }
        return null;
      }

      function runInstall(
        admittedPackId: string,
        identity: string,
        install: (signal: AbortSignal, cancelSignal?: AbortSignal | null, progress?: (update: InstallProgress) => void) => Promise<DaemonVoiceInferenceModelStatus>,
      ): Promise<DaemonVoiceInferenceModelStatus> {
        if (!ifMissing) {
          return runStopScopedInstall(admittedPackId, installSignal, () => install(installSignal, callerSignal, notifyProgress));
        }
        return sharedInstalls.run(JSON.stringify([identity, ifMissing]), (demandSignal, progress) => {
          const signal = AbortSignal.any([stopScopedController.signal, demandSignal]);
          return runStopScopedInstall(admittedPackId, signal, () => install(signal, demandSignal, progress));
        }, { signal: callerSignal ?? undefined, reportProgress: notifyProgress }).catch((error: unknown) => {
          if (callerSignal?.aborted) throw createVoiceInferenceError('cancelled');
          throw error;
        });
      }
      if (publicEntry) {
        const descriptor = publicEntry.descriptor;
        if (!descriptor?.installable || !descriptor.contribution) {
          throw createVoiceInferenceError('unsupported_runtime_family');
        }
        const runtimeFamily = descriptor.contribution.manifest.runtime.family;
        if (!isDaemonVoiceRuntimeFamilySupported(runtimeFamily)) {
          throw createVoiceInferenceError('unsupported_runtime_family');
        }
        const manifest = descriptor.contribution.manifest;
        const manifestHash = deriveVoiceModelPackManifestDigestV1(manifest);
        const identity = JSON.stringify([normalizedPackId, descriptor.pluginVersion, descriptor.artifactBinding, manifestHash]);
        return await runInstall(normalizedPackId, identity, async (signal, cancelSignal, notifyProgress) => {
          if (ifMissing) {
            const installed = await installedForDemand(normalizedPackId, await readPublicModelPackSnapshot([normalizedPackId]));
            if (installed) return installed;
          }
          await installBookkeeping.install({
            modelId: normalizedPackId,
            version: manifest.version,
            manifestHash,
            kind: manifest.kind,
            model: manifest.model,
            cancelSignal,
            performInstall: async (reportProgress) => {
              await publicModelPacks!.install({ key: normalizedPackId, signal, reportProgress: async progress => {
                notifyProgress?.(progress);
                await reportProgress(progress);
              } });
            },
          });
          await clearWarmRuntimeForPack(normalizedPackId);
          return await buildModelStatus(normalizedPackId, await readPublicModelPackSnapshot([normalizedPackId]));
        });
      }
      const safePackId = assertVoiceInferencePackIdFilesystemSafe(normalizedPackId);
      const catalogEntry = getModelPackCatalogEntry(safePackId);
      if (
        !catalogEntry
        || !isCatalogRuntimeAdmitted(catalogEntry)
      ) {
        throw createVoiceInferenceError('unsupported_runtime_family');
      }
      return await runInstall(safePackId, safePackId, async (signal, cancelSignal, notifyProgress) => {
        if (ifMissing) {
          const installed = await installedForDemand(safePackId, new Map());
          if (installed) return installed;
        }
        const manifest = await fetchManifest({ packId: safePackId, signal });
        if (enforceCatalogRuntimeManifest) {
          assertDaemonVoiceRuntimeManifestCompatible(safePackId, manifest);
        }
        await installBookkeeping.install({
          modelId: safePackId,
          version: manifest.version,
          manifestHash: hashVoiceModelPackManifest(manifest),
          kind: manifest.kind,
          model: manifest.model,
          cancelSignal,
          performInstall: async (reportProgress) => {
            await installModelPack({
              packsRootDir: paths.packsRootDir,
              manifest,
              signal,
              reportProgress: async progress => {
                notifyProgress?.(progress);
                await reportProgress(progress);
              },
            });
          },
        });
        await clearWarmRuntimeForPack(safePackId);
        return await buildModelStatus(safePackId, await readPublicModelPackSnapshot([safePackId]));
      });
    },
    acceptModelPackLicense: async (input) => {
      if (!publicModelPacks) throw createVoiceInferenceError('unsupported_runtime_family');
      const accepted = await publicModelPacks.acceptLicense(input);
      return await buildModelStatus(accepted.key, await readPublicModelPackSnapshot([accepted.key]));
    },
    removeModel: async (packId, options) => {
      const normalizedPackId = normalizePackId(packId);
      if (!normalizedPackId) {
        return;
      }
      await recoverPacks();
      const publicEntry = await publicModelPacks?.resolve(normalizedPackId);
      if (publicEntry) {
        await concurrencyCoordinator.runLifecycleExclusive(normalizedPackId, async () => {
          await clearWarmRuntimeForPack(normalizedPackId);
          await publicModelPacks!.remove(normalizedPackId);
          await installBookkeeping.remove(normalizedPackId);
        }, { signal: options?.signal });
        return;
      }
      const safePackId = assertVoiceInferencePackIdFilesystemSafe(normalizedPackId);
      await concurrencyCoordinator.runLifecycleExclusive(safePackId, async () => {
        await clearWarmRuntimeForPack(safePackId);
        await removeInstalledVoiceModelPack({ packsRootDir: paths.packsRootDir, packId: safePackId });
        await installBookkeeping.remove(safePackId);
      }, { signal: options?.signal });
    },
    warmModelPack: async (packId, callerSignal) => {
      const warmSignal = callerSignal
        ? AbortSignal.any([stopScopedController.signal, callerSignal])
        : stopScopedController.signal;
      const normalizedPackId = normalizePackId(packId);
      if (!normalizedPackId) {
        throw createVoiceInferenceError('internal_error', 'voice_inference_pack_missing');
      }
      throwIfWarmAborted(warmSignal);
      await raceWithAbort(recoverPacks(), warmSignal);
      const resident = warmRuntimeByPackId.get(normalizedPackId);
      const source = resident ? undefined : await readRuntimePackSource(normalizedPackId);
      if ((source?.task ?? resident?.manifest.task) === 'background-removal') {
        await withVisionPack(normalizedPackId, warmSignal, async () => {}, source);
        return;
      }
      // Warming is model use, not removal: an already-open stream must not hold a
      // receiver's preflight behind its entire lifetime. The warmup owner coalesces
      // loading; the shared lease retains the model and serializes native compute.
      await withModelUse(normalizedPackId, () => concurrencyCoordinator.runExclusive(normalizedPackId, async () => {
        await warmRuntimeForPack(normalizedPackId, warmSignal, { source });
      }, { signal: warmSignal }));
    },
  };
}
