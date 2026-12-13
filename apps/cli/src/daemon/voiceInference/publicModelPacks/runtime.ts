import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { lstat, rename } from 'node:fs/promises';

import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { parseModelPackManifest } from '@happier-dev/protocol/modelPacks/manifest';
import type { ModelPackManifest, VoiceModelPackIdentityV1, VoiceModelPackRuntimeV1, VoiceModelPackSupportArtifactV1 } from '@happier-dev/protocol';
import {
  deriveVoiceModelPackManifestDigestV1,
  deriveVoiceModelPackLicenseTextDigestV1,
  installModelPackWithHost,
  verifyInstalledModelPackWithHost,
  voiceModelPackArtifactBindingsEqualV1,
  voiceModelPackSha256DigestsEqualV1,
  type EffectiveVoiceModelPackDescriptorV1,
  type InstalledVoiceModelPackMetadataV1,
  type ModelPackCoreProgress,
  type ModelPackInstallerHost,
  type VoiceModelPackHostCapabilitiesV1,
  type VoiceModelPackArtifactBindingV1,
} from '@happier-dev/model-packs';

import packageJson from '../../../../package.json' with { type: 'json' };
import { readInstalledPluginCatalogSnapshot } from '@/plugins/projection/catalog/installed';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { renameStoragePathNoReplace } from '@/storage/trash/renameStoragePath';
import type { PluginFinalPolicyCurrentRuntime } from '@/plugins/runtime/policy/facts';
import {
  clearModelPackPromotionIntent,
  createNodeModelPackInstallerHost,
  inspectModelPackPromotionTopology,
  readModelPackPromotionIntents,
  reconcileModelPackPromotions,
  settleModelPackPromotion,
} from '../nodeModelPackInstallerHost';
import { createNodeInstalledModelPackIntegrityHost } from '../nodeModelPackIntegrityHost';
import {
  readInstalledVoiceModelPackManifest,
  removeInstalledVoiceModelPack,
} from '../voiceModelPackInstaller';
import { createVoiceInferenceError } from '../voiceInferenceWorker.shared';
import type { VoiceInferencePaths } from '../voiceInferencePaths';
import {
  projectInstalledDaemonPluginVoiceModelPackCatalogV1,
  type DaemonVoiceModelPackCatalogEntryV1,
} from '../pluginModelPackCatalog';
import { resolveDaemonVoiceRuntimeFamilyCapabilities } from '../runtime/runtimeFamilyRegistry';
import {
  createDaemonPublicVoiceModelPackStateStore,
  parseInstalledVoiceModelPackMetadataV1,
  parseStoredInstalledVoiceModelPackMetadataV1,
} from './state';

const PUBLIC_PACK_RECOVERY_KIND = 'daemon_public_voice_model_pack_state_v1';

type InstallProgress = Readonly<{
  phase: 'queued' | 'downloading' | 'verifying' | 'installing' | 'complete' | 'error';
  progress: number;
  bytesDownloaded?: number | null;
  totalBytes?: number | null;
  message?: string | null;
}>;

export type DaemonPublicVoiceModelPackEntry = Readonly<{
  key: string;
  identity: VoiceModelPackIdentityV1;
  directoryKey: string;
  descriptor: DaemonVoiceModelPackCatalogEntryV1 | null;
  installedMetadata: InstalledVoiceModelPackMetadataV1 | null;
  installedManifest: ModelPackManifest | null;
  runtimeDescriptor: VoiceModelPackRuntimeV1 | null;
  supportArtifacts: readonly VoiceModelPackSupportArtifactV1[];
  lastUsedAt?: number;
}>;

export type DaemonPublicVoiceModelPackRuntime = Readonly<{
  ready(): Promise<void>;
  list(keys?: readonly string[], scope?: 'voice', mode?: 'detail' | 'inventory'): Promise<readonly DaemonPublicVoiceModelPackEntry[]>;
  resolve(key: string): Promise<DaemonPublicVoiceModelPackEntry | null>;
  install(input: Readonly<{
    key: string;
    signal: AbortSignal;
    reportProgress?: (progress: InstallProgress) => Promise<void> | void;
  }>): Promise<DaemonPublicVoiceModelPackEntry>;
  acceptLicense(input: Readonly<{
    qualifiedPackId: string;
    pluginId: string;
    packId: string;
    pluginVersion: string;
    packVersion: string;
    licenseId: string;
    licenseSourceUrl: string;
    licenseTextDigest: string;
    artifactBinding: VoiceModelPackArtifactBindingV1;
  }>): Promise<DaemonPublicVoiceModelPackEntry>;
  remove(key: string, options?: Readonly<{ retainTo?: string; beforeEffect?: () => Promise<void> }>): Promise<void>;
  adopt(key: string, directory: string, options?: Readonly<{ metadata: InstalledVoiceModelPackMetadataV1; beforeEffect?: () => Promise<void> }>): Promise<DaemonPublicVoiceModelPackEntry>;
  /** Called by the worker only after a successful fresh model load. */
  recordLoaded(key: string): Promise<void>;
  subscribeChanges(listener: (packId?: string) => void): () => void;
  /** Reload is the existing admission-currentness event for public packs. */
  subscribeInvalidations?: (listener: (changedPluginIds: readonly string[]) => void) => () => void;
}>;

type PublicPackInstallerHostInput = Readonly<{
  packsRootDir: string;
}>;

function buildLegacyManifest(descriptor: EffectiveVoiceModelPackDescriptorV1): ModelPackManifest {
  if (!descriptor.contribution || !descriptor.directoryKey) throw new Error('voice_model_pack_descriptor_invalid');
  const manifest = descriptor.contribution.manifest;
  return parseModelPackManifest({
    packId: descriptor.directoryKey,
    kind: manifest.kind,
    ...(manifest.kind === 'transformers_onnx' ? { task: descriptor.contribution.task } : {}),
    model: manifest.model,
    version: manifest.version,
    ...(manifest.voices ? { voices: manifest.voices } : {}),
    ...(manifest.defaultVoiceId ? { defaultVoiceId: manifest.defaultVoiceId } : {}),
    files: manifest.files,
  });
}

function scopeStateFilePath(paths: VoiceInferencePaths, accountId: string, machineId: string): string {
  const digest = createHash('sha256')
    .update('happier.voice.public-model-packs.scope.v1\0')
    .update(accountId)
    .update('\0')
    .update(machineId)
    .digest('hex');
  return join(paths.rootDir, 'public-model-packs', `scope-${digest}.v1.json`);
}

export function resolveDefaultDaemonVoiceModelPackHostCapabilities(
  platform: NodeJS.Platform,
  architecture: string,
): VoiceModelPackHostCapabilitiesV1 | null {
  const supportsOwnedRuntime = (
    ((platform === 'darwin' || platform === 'linux') && (architecture === 'arm64' || architecture === 'x64'))
    || (platform === 'win32' && architecture === 'x64')
  );
  if (!supportsOwnedRuntime) return null;
  return {
    executionHost: 'daemon',
    hostVersion: packageJson.version,
    platform: platform as 'darwin' | 'linux' | 'win32',
    architecture: architecture as 'arm64' | 'x64',
    runtimeFamilies: resolveDaemonVoiceRuntimeFamilyCapabilities(),
  };
}

function defaultHostCapabilities(): VoiceModelPackHostCapabilitiesV1 | null {
  return resolveDefaultDaemonVoiceModelPackHostCapabilities(process.platform, process.arch);
}

export function createDaemonPublicVoiceModelPackRuntime(params: Readonly<{
  accountId: string;
  machineId: string;
  happyHomeDir: string;
  paths: VoiceInferencePaths;
  host?: VoiceModelPackHostCapabilitiesV1;
  /** Test/system boundary for network + filesystem effects; orchestration stays canonical. */
  createInstallerHost?: (input: PublicPackInstallerHostInput) => ModelPackInstallerHost;
  /** Persistence-path boundary for isolated integration tests. */
  stateFilePath?: string;
  now?: () => number;
  /** Applied daemon-runtime policy boundary. Tests may inject exact admission facts. */
  readPluginFinalPolicyCurrentRuntimes?: () => Promise<ReadonlyMap<string, PluginFinalPolicyCurrentRuntime> | null>;
}>): DaemonPublicVoiceModelPackRuntime {
  const state = createDaemonPublicVoiceModelPackStateStore({
    stateFilePath: params.stateFilePath ?? scopeStateFilePath(params.paths, params.accountId, params.machineId),
    accountId: params.accountId,
    machineId: params.machineId,
  });
  const host = params.host ?? defaultHostCapabilities();
  const now = params.now ?? Date.now;
  const changeListeners = new Set<(packId?: string) => void>();
  const notifyChanged = (packId?: string) => {
    for (const listener of changeListeners) listener(packId);
  };
  let reconciliation: Promise<void> | null = null;

  const metadataEqual = (
    left: InstalledVoiceModelPackMetadataV1 | null,
    right: InstalledVoiceModelPackMetadataV1 | null,
  ): boolean => JSON.stringify(left) === JSON.stringify(right);

  const promotionScopeKey = JSON.stringify([params.accountId, params.machineId]);
  const promotionIdentityKey = (metadata: InstalledVoiceModelPackMetadataV1): string => JSON.stringify([
    metadata.identity.pluginId,
    metadata.identity.packId,
  ]);

  async function reconcilePendingPromotions(): Promise<void> {
    await reconcileModelPackPromotions(params.paths.packsRootDir);
    const intents = await readModelPackPromotionIntents(params.paths.packsRootDir);
    for (const intent of intents) {
      if (intent.recovery?.kind !== PUBLIC_PACK_RECOVERY_KIND) {
        throw new Error('voice_model_pack_promotion_recovery_owner_unknown');
      }
      const raw = intent.recovery.value;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('voice_model_pack_promotion_recovery_invalid');
      }
      const record = raw as Readonly<Record<string, unknown>>;
      if (typeof record.accountId !== 'string' || typeof record.machineId !== 'string') {
        throw new Error('voice_model_pack_promotion_recovery_invalid');
      }
      if (record.accountId !== params.accountId || record.machineId !== params.machineId) {
        // Metadata recovery belongs to the scope that started this install.
        // Preserve its intent and bytes until it returns, without blocking
        // unrelated Voice work that shares this server's pack directory.
        continue;
      }
      let before: InstalledVoiceModelPackMetadataV1 | null;
      let after: InstalledVoiceModelPackMetadataV1;
      try {
        before = record.before === null ? null : parseStoredInstalledVoiceModelPackMetadataV1(record.before);
        after = parseStoredInstalledVoiceModelPackMetadataV1(record.after);
      } catch {
        throw new Error('voice_model_pack_promotion_recovery_invalid');
      }
      if (after.directoryKey !== intent.packId || (before && before.directoryKey !== intent.packId)) {
        throw new Error('voice_model_pack_promotion_recovery_invalid');
      }
      if (
        (before === null && intent.priorInstall !== null)
        || (before !== null && (
          intent.priorInstall?.scopeKey !== promotionScopeKey
          || intent.priorInstall.identityKey !== promotionIdentityKey(before)
          || promotionIdentityKey(before) !== promotionIdentityKey(after)
        ))
      ) {
        throw new Error('voice_model_pack_promotion_recovery_invalid');
      }
      const currentState = await state.read();
      const current = currentState.installed.find((candidate) => (
        candidate.identity.pluginId === after.identity.pluginId
        && candidate.identity.packId === after.identity.packId
      )) ?? null;
      let outcome: 'commit' | 'rollback';
      if (intent.phase === 'metadata_committed') {
        if (metadataEqual(current, after)) outcome = 'commit';
        else if (metadataEqual(current, before)) outcome = 'rollback';
        else throw new Error('voice_model_pack_promotion_state_diverged');
      } else if (intent.phase === 'rollback_pending' || intent.phase === 'swap_prepared') {
        if (!metadataEqual(current, after) && !metadataEqual(current, before)) {
          throw new Error('voice_model_pack_promotion_state_diverged');
        }
        outcome = 'rollback';
      }
      else if (metadataEqual(current, after)) outcome = 'commit';
      else if (metadataEqual(current, before)) outcome = 'rollback';
      else throw new Error('voice_model_pack_promotion_state_diverged');

      const topology = await inspectModelPackPromotionTopology(params.paths.packsRootDir, intent.packId);
      if (outcome === 'rollback' && intent.priorInstall && !topology.liveExists && !topology.backupExists) {
        throw new Error('model_pack_promotion_prior_missing');
      }
      if (outcome === 'commit' && !topology.liveExists) {
        if (before && topology.backupExists) outcome = 'rollback';
        else throw new Error('voice_model_pack_promotion_live_missing');
      }

      if (outcome === 'commit') {
        if (!metadataEqual(current, after)) await state.recordInstalled(after);
        await settleModelPackPromotion({
          packsRootDir: params.paths.packsRootDir,
          packId: intent.packId,
          outcome: 'commit',
        });
      } else {
        await settleModelPackPromotion({
          packsRootDir: params.paths.packsRootDir,
          packId: intent.packId,
          outcome: 'rollback',
          clearIntent: false,
          priorInstall: intent.priorInstall,
        });
        if (before) await state.recordInstalled(before);
        else await state.removeInstalled(after.identity);
        await clearModelPackPromotionIntent(params.paths.packsRootDir, intent.packId);
      }
    }
  }

  function ready(): Promise<void> {
    reconciliation ??= reconcilePendingPromotions().catch(error => {
      reconciliation = null;
      throw error;
    });
    return reconciliation;
  }

  async function project(keys?: readonly string[], scope?: 'voice', mode: 'detail' | 'inventory' = 'detail'): Promise<readonly DaemonPublicVoiceModelPackEntry[]> {
    const requestedKeys = keys === undefined ? null : new Set(keys);
    if (requestedKeys?.size === 0) return [];
    const durable = await state.read();
    const pluginCatalog = await readInstalledPluginCatalogSnapshot({ happyHomeDir: params.happyHomeDir,
      ...(requestedKeys ? { pluginIds: [...requestedKeys].flatMap((key) => {
        const identity = parseQualifiedPluginContributionKey(key);
        return identity ? [identity.pluginId] : [];
      }) } : {}),
    });
    let descriptors: readonly DaemonVoiceModelPackCatalogEntryV1[] = [];
    if (host) {
      const injectedPolicy = params.readPluginFinalPolicyCurrentRuntimes
        ? await params.readPluginFinalPolicyCurrentRuntimes()
        : undefined;
      const lease = injectedPolicy === undefined
        ? pluginReloadController.tryAcquireRuntimeRegistry()
        : null;
      const currentPluginRuntimes = injectedPolicy
        ?? lease?.registry.pluginFinalPolicyCurrentRuntimesById
        ?? null;
      if (currentPluginRuntimes) {
        try {
          descriptors = await projectInstalledDaemonPluginVoiceModelPackCatalogV1({
            installedPlugins: pluginCatalog.entries,
            currentPluginRuntimes,
            ...(lease?.registry.readPluginSourceCustody
              ? { resolvePluginSourceCustody: lease.registry.readPluginSourceCustody }
              : {}),
            host,
            acceptedLicenses: durable.licenseAcceptances,
            licenseScope: {
              accountId: params.accountId,
              executionHost: 'daemon',
              hostId: params.machineId,
            },
            installedMetadata: durable.installed,
            ...(requestedKeys ? { packKeys: requestedKeys } : {}),
          });
        } finally {
          await lease?.release();
        }
      }
    }
    const entries: Promise<DaemonPublicVoiceModelPackEntry>[] = [];
    const activeIdentityKeys = new Set<string>();
    for (const descriptor of descriptors) {
      if (!descriptor.identity || !descriptor.directoryKey || !descriptor.contribution) continue;
      const identityKey = JSON.stringify([descriptor.identity.pluginId, descriptor.identity.packId]);
      activeIdentityKeys.add(identityKey);
      if (scope === 'voice' && descriptor.contribution.manifest.kind === 'transformers_onnx') continue;
      const installedMetadata = durable.installed.find((candidate) => (
        candidate.identity.pluginId === descriptor.identity?.pluginId
        && candidate.identity.packId === descriptor.identity?.packId
      )) ?? null;
      const key = buildQualifiedPluginContributionKey({
        pluginId: descriptor.identity.pluginId,
        localId: descriptor.identity.packId,
      });
      if (requestedKeys && !requestedKeys.has(key)) continue;
      entries.push((async () => Object.freeze({
        key,
        identity: descriptor.identity,
        directoryKey: descriptor.directoryKey,
        descriptor,
        installedMetadata,
        ...(installedMetadata?.lastUsedAt !== undefined ? { lastUsedAt: installedMetadata.lastUsedAt } : {}),
        installedManifest: installedMetadata && mode === 'detail'
          ? await readInstalledVoiceModelPackManifest({
              packsRootDir: params.paths.packsRootDir,
              packId: installedMetadata.directoryKey,
            })
          : null,
        runtimeDescriptor: descriptor.contribution.manifest.runtime,
        supportArtifacts: Object.freeze([...(descriptor.contribution.manifest.supportArtifacts ?? [])]),
      }))());
    }
    for (const metadata of durable.installed) {
      const identityKey = JSON.stringify([metadata.identity.pluginId, metadata.identity.packId]);
      if (activeIdentityKeys.has(identityKey)) continue;
      const key = buildQualifiedPluginContributionKey({
        pluginId: metadata.identity.pluginId,
        localId: metadata.identity.packId,
      });
      if (requestedKeys && !requestedKeys.has(key)) continue;
      entries.push((async () => Object.freeze({
        key,
        identity: metadata.identity,
        directoryKey: metadata.directoryKey,
        descriptor: null,
        installedMetadata: metadata,
        ...(metadata.lastUsedAt !== undefined ? { lastUsedAt: metadata.lastUsedAt } : {}),
        installedManifest: mode === 'detail' ? await readInstalledVoiceModelPackManifest({
          packsRootDir: params.paths.packsRootDir,
          packId: metadata.directoryKey,
        }) : null,
        runtimeDescriptor: null,
        supportArtifacts: Object.freeze([]),
      }))());
    }
    for (const cleanupOnly of durable.unboundInstalled) {
      const identityKey = JSON.stringify([
        cleanupOnly.identity.pluginId,
        cleanupOnly.identity.packId,
      ]);
      if (activeIdentityKeys.has(identityKey)) continue;
      const key = buildQualifiedPluginContributionKey({
        pluginId: cleanupOnly.identity.pluginId,
        localId: cleanupOnly.identity.packId,
      });
      if (requestedKeys && !requestedKeys.has(key)) continue;
      entries.push((async () => Object.freeze({
        key,
        identity: cleanupOnly.identity,
        directoryKey: cleanupOnly.directoryKey,
        descriptor: null,
        installedMetadata: null,
        installedManifest: null,
        runtimeDescriptor: null,
        supportArtifacts: Object.freeze([]),
      }))());
    }
    return Object.freeze((await Promise.all(entries)).sort((left, right) => left.key.localeCompare(right.key)));
  }

  const resolve = async (key: string): Promise<DaemonPublicVoiceModelPackEntry | null> => (
    (await project([key])).find((entry) => entry.key === key) ?? null
  );

  return Object.freeze({
    ready,
    list: project,
    resolve,
    recordLoaded: async (key) => {
      await ready();
      const durable = await state.read();
      const installed = durable.installed.find((metadata) => buildQualifiedPluginContributionKey({
        pluginId: metadata.identity.pluginId,
        localId: metadata.identity.packId,
      }) === key);
      if (installed && await state.recordLoaded(installed.identity, now())) notifyChanged();
    },
    subscribeChanges: (listener) => {
      changeListeners.add(listener);
      return () => { changeListeners.delete(listener); };
    },
    acceptLicense: async (input) => {
      await ready();
      const entry = await resolve(input.qualifiedPackId);
      const descriptor = entry?.descriptor;
      const contribution = descriptor?.contribution;
      const license = contribution?.manifest.license;
      if (!entry || !descriptor || !contribution || !license?.requiresAcceptance || !license.text) {
        throw new Error('voice_model_pack_license_not_reviewable');
      }
      const exact = descriptor.identity?.pluginId === input.pluginId
        && descriptor.identity.packId === input.packId
        && descriptor.pluginVersion === input.pluginVersion
        && contribution.manifest.version === input.packVersion
        && license.id === input.licenseId
        && license.url === input.licenseSourceUrl
        && voiceModelPackSha256DigestsEqualV1(
          deriveVoiceModelPackLicenseTextDigestV1(license.text),
          input.licenseTextDigest,
        )
        && voiceModelPackArtifactBindingsEqualV1(descriptor.artifactBinding, input.artifactBinding);
      if (!exact || !descriptor.identity) throw new Error('voice_model_pack_license_binding_changed');
      await state.acceptLicense({
        identity: descriptor.identity,
        packVersion: contribution.manifest.version,
        licenseId: license.id,
        licenseSourceUrl: license.url,
        licenseTextDigest: deriveVoiceModelPackLicenseTextDigestV1(license.text),
        artifactBinding: descriptor.artifactBinding,
        acceptedAtMs: now(),
      });
      const accepted = await resolve(input.qualifiedPackId);
      if (!accepted) throw new Error('voice_model_pack_license_state_missing');
      notifyChanged(input.qualifiedPackId);
      return accepted;
    },
    install: async ({ key, signal, reportProgress }) => {
      await ready();
      const entry = await resolve(key);
      const descriptor = entry?.descriptor;
      if (!entry || !descriptor || !descriptor.installable || !descriptor.identity || !descriptor.directoryKey || !descriptor.contribution) {
        throw new Error('voice_model_pack_not_installable');
      }
      const manifest = buildLegacyManifest(descriptor);
      const metadata: InstalledVoiceModelPackMetadataV1 = {
        schemaVersion: 1,
        identity: descriptor.identity,
        directoryKey: descriptor.directoryKey,
        pluginVersion: descriptor.pluginVersion,
        artifactBinding: descriptor.artifactBinding,
        packVersion: descriptor.contribution.manifest.version,
        manifestDigest: deriveVoiceModelPackManifestDigestV1(descriptor.contribution.manifest),
        verifiedAtMs: now(),
      };
      const priorMetadata = entry.installedMetadata;
      const totalBytes = manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0);
      await reportProgress?.({ phase: 'downloading', progress: 0, bytesDownloaded: 0, totalBytes });
      const installerHost = params.createInstallerHost?.({
        packsRootDir: params.paths.packsRootDir,
      }) ?? createNodeModelPackInstallerHost({
        packsRootDir: params.paths.packsRootDir,
      });
      try {
        await installModelPackWithHost({
          host: installerHost,
          packId: manifest.packId,
          manifest,
          priorManifest: priorMetadata
            ? await readInstalledVoiceModelPackManifest({ packsRootDir: params.paths.packsRootDir, packId: manifest.packId }) ?? undefined
            : undefined,
          signal,
          sourceBinding: {
            kind: 'plugin',
            pluginId: descriptor.identity.pluginId,
            packId: descriptor.identity.packId,
            pluginVersion: descriptor.pluginVersion,
            artifactBinding: descriptor.artifactBinding,
          },
          priorInstall: priorMetadata
            ? Object.freeze({
                scopeKey: promotionScopeKey,
                identityKey: promotionIdentityKey(priorMetadata),
              })
            : null,
          onProgress: (progress: ModelPackCoreProgress) => {
            void reportProgress?.({
              phase: 'downloading',
              progress: progress.total > 0 ? Math.min(1, progress.loaded / progress.total) : 1,
              bytesDownloaded: progress.loaded,
              totalBytes: progress.total,
            });
          },
          durableCommit: {
            recovery: {
              kind: PUBLIC_PACK_RECOVERY_KIND,
              value: {
                accountId: params.accountId,
                machineId: params.machineId,
                before: priorMetadata,
                after: metadata,
              },
            },
            commit: async () => {
              const current = await resolve(key);
              const currentDescriptor = current?.descriptor;
              if (
                !currentDescriptor?.installable
                || currentDescriptor.status !== 'available'
                || currentDescriptor.identity?.pluginId !== metadata.identity.pluginId
                || currentDescriptor.identity.packId !== metadata.identity.packId
                || currentDescriptor.pluginVersion !== metadata.pluginVersion
                || !voiceModelPackArtifactBindingsEqualV1(currentDescriptor.artifactBinding, metadata.artifactBinding)
                || !currentDescriptor.contribution
                || deriveVoiceModelPackManifestDigestV1(currentDescriptor.contribution.manifest) !== metadata.manifestDigest
              ) {
                throw new Error('voice_model_pack_source_stale');
              }
              await state.recordInstalled(metadata);
            },
            rollback: async () => {
              if (priorMetadata) await state.recordInstalled(priorMetadata);
              else await state.removeInstalled(descriptor.identity);
            },
          },
        });
      } catch (error) {
        reconciliation = null;
        if (signal.aborted) throw createVoiceInferenceError('cancelled');
        throw error;
      }
      const installed = await resolve(key);
      if (!installed) throw new Error('voice_model_pack_install_state_missing');
      notifyChanged(key);
      return installed;
    },
    adopt: async (key, directory, options) => {
      await ready();
      const entry = await resolve(key);
      const descriptor = entry?.descriptor;
      if (!entry || !descriptor?.installable || !descriptor.identity || !descriptor.contribution || !descriptor.directoryKey) {
        throw new Error('voice_model_pack_not_installable');
      }
      const metadata = parseInstalledVoiceModelPackMetadataV1(options?.metadata ?? {
        schemaVersion: 1, identity: descriptor.identity, directoryKey: descriptor.directoryKey,
        pluginVersion: descriptor.pluginVersion, artifactBinding: descriptor.artifactBinding,
        packVersion: descriptor.contribution.manifest.version,
        manifestDigest: deriveVoiceModelPackManifestDigestV1(descriptor.contribution.manifest), verifiedAtMs: now(),
      });
      const matchesDescriptor = (current: DaemonPublicVoiceModelPackEntry | null) => {
        const candidate = current?.descriptor;
        return candidate?.installable === true && candidate.identity?.pluginId === metadata.identity.pluginId
          && candidate.identity.packId === metadata.identity.packId && candidate.directoryKey === metadata.directoryKey
          && candidate.pluginVersion === metadata.pluginVersion && candidate.contribution?.manifest.version === metadata.packVersion
          && voiceModelPackArtifactBindingsEqualV1(candidate.artifactBinding, metadata.artifactBinding)
          && deriveVoiceModelPackManifestDigestV1(candidate.contribution.manifest) === metadata.manifestDigest;
      };
      if (!matchesDescriptor(entry)) throw new Error('voice_model_pack_source_stale');
      const destination = join(params.paths.packsRootDir, metadata.directoryKey);
      const retainedInfo = await lstat(directory).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      });
      const recoveringMovedBytes = retainedInfo === null;
      if (!recoveringMovedBytes && entry.installedMetadata) throw new Error('voice_model_pack_restore_occupied');
      const sourceDirectory = recoveringMovedBytes ? destination : directory;
      const sourceInfo = retainedInfo ?? await lstat(destination);
      if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) throw new Error('model_pack_installed_file_invalid');
      const sourcePackId = basename(sourceDirectory);
      const sourceRoot = dirname(sourceDirectory);
      const actualManifest = await readInstalledVoiceModelPackManifest({ packsRootDir: sourceRoot, packId: sourcePackId });
      if (!actualManifest) throw new Error('model_pack_installed_manifest_mismatch');
      const sourceIntegrityHost = createNodeInstalledModelPackIntegrityHost(sourceRoot);
      await verifyInstalledModelPackWithHost({
        host: { streamFile: (_packId, filePath, onChunk) => sourceIntegrityHost.streamFile(sourcePackId, filePath, onChunk) },
        packId: metadata.directoryKey, expectedManifest: buildLegacyManifest(descriptor), actualManifest,
      });
      const current = await resolve(key);
      if (!matchesDescriptor(current)) throw new Error('voice_model_pack_source_stale');
      const installed = current?.installedMetadata;
      if (installed && (!recoveringMovedBytes || installed.identity.pluginId !== metadata.identity.pluginId
        || installed.identity.packId !== metadata.identity.packId || installed.directoryKey !== metadata.directoryKey
        || installed.pluginVersion !== metadata.pluginVersion || installed.packVersion !== metadata.packVersion
        || installed.manifestDigest !== metadata.manifestDigest
        || !voiceModelPackArtifactBindingsEqualV1(installed.artifactBinding, metadata.artifactBinding))) {
        throw new Error('voice_model_pack_restore_occupied');
      }
      if (!recoveringMovedBytes) {
        try { await lstat(destination); throw new Error('voice_model_pack_restore_occupied'); }
        catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
      }
      await options?.beforeEffect?.();
      if (!recoveringMovedBytes) await renameStoragePathNoReplace(directory, destination);
      if (!installed) {
        try { await state.recordInstalled(metadata, recoveringMovedBytes ? { beforeEffect: options?.beforeEffect } : undefined); }
        catch (error) { if (!recoveringMovedBytes) await rename(destination, directory); throw error; }
      }
      notifyChanged(key);
      const adopted = await resolve(key);
      if (!adopted) throw new Error('voice_model_pack_install_state_missing');
      return adopted;
    },
    remove: async (key, options) => {
      await ready();
      const entry = await resolve(key);
      if (!entry) return;
      const source = join(params.paths.packsRootDir, entry.directoryKey);
      if (options?.retainTo) {
        const info = await lstat(source).catch(error => {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
          throw error;
        });
        if (!info) {
          const retainedInfo = await lstat(options.retainTo);
          if (!retainedInfo.isDirectory() || retainedInfo.isSymbolicLink()) throw new Error('model_pack_installed_file_invalid');
          // Trash proves retained identity and the original source's absence;
          // recovery completes bookkeeping without moving bytes again.
          await options.beforeEffect?.();
          if (entry.installedMetadata) await state.removeInstalled(entry.identity, { beforeEffect: options.beforeEffect });
        } else {
          if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('model_pack_installed_file_invalid');
          try { await lstat(options.retainTo); throw new Error('voice_model_pack_restore_occupied'); }
          catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
          await options.beforeEffect?.();
          await rename(source, options.retainTo);
          try { await state.removeInstalled(entry.identity); }
          catch (error) { await rename(options.retainTo, source); throw error; }
        }
      } else {
        await options?.beforeEffect?.();
        await removeInstalledVoiceModelPack({ packsRootDir: params.paths.packsRootDir, packId: entry.directoryKey });
        await state.removeInstalled(entry.identity);
      }
      notifyChanged(entry.key);
    },
    subscribeInvalidations: (listener) => pluginReloadController.subscribe((result) => {
      if (result.changedPluginIds.length > 0) listener(result.changedPluginIds);
    }),
  });
}
